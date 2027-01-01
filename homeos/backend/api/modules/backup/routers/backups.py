"""管理员加密业务备份路由（``/api/v1/backups/*``）。

export / inspect / cancel job / restore，含会话绑定票据、管理员密码限流、导出前 flush、
恢复后素材目录刷新。
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote
from uuid import uuid4

from fastapi import Depends, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from ..backup_guard import owner_session_key, verify_admin_password
from ..business_backup import (
    JOB_TTL_SECONDS,
    MAX_ARCHIVE,
    BackupError,
    backup_busy_payload,
    create_archive,
    dispose_databases,
    inspect_archive,
    refresh_runtime_after_restore,
    restore_business,
)
from ..secrets_ack import require_secrets_acknowledgment
from ...logs.log_dictionary import BACKUP_PHASES
from ....dependencies import ROLE_ADMIN, authenticated_short_lived_user, owner_only_user
from ....platform.http.diagnostics import (
    CODE_HINTS,
    exception_context,
    failure_trace,
    update_request_context,
)
from ....platform.http.nest_router import NestRouter
from ....platform.runtime.async_work import durable_work
from ....platform.security.auth_context import require_user
from ....platform.security.request_origin import require_same_origin_write

router = NestRouter(prefix="/backups", tags=["backups"])

logger = logging.getLogger("homeos.api.backups")


class ExportRequest(BaseModel):
    password: str = Field(min_length=8, max_length=128)


class RestoreRequest(BaseModel):
    ticket: str = Field(pattern="^[a-f0-9]{32}$")
    adminPassword: str = Field(min_length=1, max_length=128)
    confirm: bool = False
    #: 备份包不含 secrets/ 时必须显式勾选风险确认，否则禁止恢复（半恢复会导致 HA 令牌无法解密）。商业授权不在备份范围内，恢复时保持本机原样，与此确认无关。
    acknowledgeMissingSecrets: bool = False


def _gate(request: Request):
    return request.app.state.business_backup


def _dir_stats(directory: Path) -> dict[str, Any]:
    """目录内文件数与总字节数（递归，跳过不可读项）。"""
    if not directory.is_dir():
        return {"exists": False, "count": 0, "size": 0}
    count = 0
    size = 0
    for entry in directory.rglob("*"):
        try:
            if entry.is_file():
                count += 1
                size += entry.stat().st_size
        except OSError:
            continue
    return {"exists": count > 0, "count": count, "size": size}


def _storage_stats(database_path: Path, ui_assets_dir: Path) -> tuple[bool, int, dict[str, Any]]:
    database_size = 0
    database_exists = database_path.is_file()
    for suffix in ("", "-wal", "-shm"):
        candidate = Path(f"{database_path}{suffix}")
        try:
            if candidate.is_file():
                database_size += candidate.stat().st_size
        except OSError:
            continue
    backgrounds = _dir_stats(ui_assets_dir / "backgrounds")
    return database_exists, database_size, backgrounds


@router.get("/stats")
async def backup_stats(request: Request, _owner: Any = Depends(owner_only_user)) -> dict[str, Any]:
    """备份概况：数据库文件体积、背景图数量、方案数量。

    与参考实现 ``GET /backup/stats`` 同口径；差异：本项目没有自定义图标库（历史 ``icons``
    目录已在启动时退役，见 ``UiConfigStaticAssetService.retire_legacy_icon_assets``），
    因此返回 ``backgrounds`` 而不是 ``icons``。
    """
    settings = request.app.state.settings
    database_exists, database_size, backgrounds = await asyncio.to_thread(
        _storage_stats, Path(settings.database_path), Path(settings.ui_assets_dir)
    )
    layouts = 0
    try:
        ui_config = getattr(request.app.state, "ui_config", None)
        profiles = await asyncio.to_thread(ui_config.list_profiles) if ui_config is not None else None
        layouts = len(profiles) if isinstance(profiles, list) else 0
    except Exception as exc:  # 概况失败不该让整个面板报错
        logger.debug("统计方案数量失败: %s", exc)
    return {
        "success": True,
        "data": {
            "database": {"exists": database_exists, "size": database_size},
            "backgrounds": backgrounds,
            "layout": {"exists": layouts > 0, "count": layouts},
        },
    }


def _owner_key(request: Request, user: dict[str, Any]) -> str:
    return owner_session_key(request, user)


def _backup_phase(request: Request, phase: str, stage: str | None = None, **fields: Any) -> str:
    """把当前备份/恢复步骤写入请求诊断上下文；返回归一化 phase 码。"""
    code = phase if phase.startswith("backup-") else f"backup-{phase}"
    label = stage or BACKUP_PHASES.get(code) or code
    update_request_context(request, phase=code, stage=label, **fields)
    return code


def _backup_progress(request: Request):
    def report(phase: str) -> None:
        _backup_phase(request, phase)

    return report


def _backup_error_response(
    request: Request,
    status_code: int,
    detail: str,
    *,
    code: str | None = "BACKUP_FAILED",
    reason: str | None = None,
    hint: str | None = None,
    stage: str | None = None,
    persistence_state: str | None = None,
    retry_after: int | None = None,
    extra: dict[str, Any] | None = None,
) -> JSONResponse:
    context = getattr(request.state, "diagnostic_context", {}) or {}
    current_phase = str(context.get("phase") or "")
    label = stage or str(context.get("stage") or BACKUP_PHASES.get(current_phase) or "")
    failure_reason = reason or detail
    failure_hint = hint or CODE_HINTS.get("BACKUP_FAILED")
    updates: dict[str, Any] = {"reason": failure_reason, "hint": failure_hint}
    if code:
        updates["code"] = code
    if label:
        updates["stage"] = label
    if persistence_state:
        updates["persistenceState"] = persistence_state
    if retry_after is not None:
        updates["retryAfterSeconds"] = retry_after
    update_request_context(request, **updates)
    body: dict[str, Any] = {"detail": detail, "message": detail, "reason": failure_reason}
    if code:
        body["code"] = code
    if failure_hint:
        body["hint"] = failure_hint
    if label:
        body["stage"] = label
    if persistence_state:
        body["persistenceState"] = persistence_state
    if retry_after is not None:
        body["retryAfterSeconds"] = retry_after
    if extra:
        body.update(extra)
    headers = {"Retry-After": str(retry_after)} if retry_after is not None else None
    return JSONResponse(status_code=status_code, content=body, headers=headers)


def _busy_response(request: Request, state: str = "maintenance") -> JSONResponse | None:
    """还原进行中/启动恢复未完成时拒绝其他备份操作。"""
    gate = _gate(request)
    if state == "maintenance" and not gate.maintenance:
        return None
    if state == "recovery-required" and not gate.recovery_required:
        return None
    payload = backup_busy_payload(state if state == "recovery-required" else "maintenance")
    update_request_context(
        request,
        code=payload["code"],
        reason=payload["reason"],
        hint=payload["hint"],
        stage=payload["stage"],
        persistenceState=payload["persistenceState"],
        retryAfterSeconds=payload["retryAfterSeconds"],
    )
    return JSONResponse(
        status_code=503,
        content=payload,
        headers={"Retry-After": str(payload["retryAfterSeconds"])},
    )


async def _job_for(
    request: Request, user: dict[str, Any], ticket: str
) -> dict[str, Any] | None:
    gate = _gate(request)
    await gate.expire_jobs_async()
    job = gate.jobs.get(ticket)
    if job is None:
        return None
    if job.get("owner") != _owner_key(request, user):
        return None
    return job


async def _drop_owner_jobs(gate: Any, owner: str, *, keep: str | None = None) -> None:
    stale = [
        ticket
        for ticket, job in gate.jobs.items()
        if job.get("owner") == owner and ticket != keep
    ]
    for ticket in stale:
        job = gate.jobs.pop(ticket, None)
        if job:
            await gate.cleanup_job_async(job.get("directory"))


def _missing_secrets_response(
    request: Request, job: dict[str, Any], payload: RestoreRequest
) -> JSONResponse | None:
    """备份包缺 secrets/ 且未勾选风险确认时，返回 400；通过则返回 None。"""
    # 先落到具名变量再判类型：直接写``job.get("preview") if isinstance(job.get("preview"), dict) else {}``时 pyright 对同一个 Call 表达式重复求值只做「收窄到 dict」，返回类型仍是 ``dict | None``，下一行的 ``preview.get`` 就会报 Optional 成员访问。
    raw_preview = job.get("preview")
    preview: dict[str, Any] = raw_preview if isinstance(raw_preview, dict) else {}
    try:
        require_secrets_acknowledgment(
            bool(preview.get("hasSecrets")),
            acknowledged=bool(payload.acknowledgeMissingSecrets),
        )
    except BackupError as error:
        return _backup_error_response(
            request,
            400,
            str(error),
            code="BACKUP_FAILED",
            reason=str(error),
            persistence_state="业务恢复未提交",
        )
    return None


async def _restore_precheck(
    payload: RestoreRequest,
    request: Request,
    user: dict[str, Any],
) -> tuple[Any, dict[str, Any]] | JSONResponse:
    """恢复前校验：同会话 / 忙 / 回退中 / 确认 / 票据 / 缺 secrets。成功返回 ``(gate, job)``。"""
    session_error = await _ensure_same_admin_session(request, user)
    if session_error is not None:
        return session_error
    busy = _busy_response(request)
    if busy is not None:
        return busy
    gate = _gate(request)
    await gate.expire_jobs_async()
    if gate.recovery_required:
        recovery = _busy_response(request, "recovery-required")
        if recovery is not None:
            return recovery
    if not payload.confirm:
        return _backup_error_response(
            request,
            400,
            "请先确认覆盖当前业务数据。",
            code="BACKUP_FAILED",
            persistence_state="业务恢复未提交",
        )
    job = await _job_for(request, user, payload.ticket)
    if job is None:
        return _backup_error_response(
            request,
            400,
            "检查结果已失效，请重新选择并检查备份文件。",
            code="BACKUP_FAILED",
            persistence_state="业务恢复未提交",
        )
    secrets_error = _missing_secrets_response(request, job, payload)
    if secrets_error is not None:
        return secrets_error
    return gate, job


def _check_same_admin_session(
    request: Request, user: dict[str, Any]
) -> JSONResponse | None:
    """恢复/检查前再验短会话（同步 DB 部分，由 ``_ensure_same_admin_session`` 放进线程池）。"""
    try:
        fresh = authenticated_short_lived_user(request, Response())
    except Exception:
        logger.warning("恢复/检查前短会话校验失败", exc_info=True)
        return JSONResponse(
            status_code=401, content={"detail": "登录状态已变化，请重新登录。"}
        )
    if str(getattr(fresh, "id", "")) != str(user.get("userId") or ""):
        return JSONResponse(
            status_code=401, content={"detail": "登录状态已变化，请重新登录。"}
        )
    # 会话期间被降权 / 停用的账号不能继续走恢复路径：这里的角色要求与密码门禁一致。
    if str(getattr(fresh, "role", "") or "").strip().upper() != ROLE_ADMIN or not bool(
        getattr(fresh, "is_active", True)
    ):
        return JSONResponse(status_code=403, content={"detail": "仅管理员可执行该操作。"})
    return None


async def _ensure_same_admin_session(
    request: Request, user: dict[str, Any]
) -> JSONResponse | None:
    """恢复/检查前再验短会话，防止登录态中途变化；同步 DB 鉴权放 worker 线程。"""
    return await asyncio.to_thread(_check_same_admin_session, request, user)


@router.post("/export", status_code=200)
async def export_backup(
    payload: ExportRequest,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    require_same_origin_write(request)
    _backup_phase(request, "backup-admin-check")
    busy = _busy_response(request)
    if busy is not None:
        return busy
    gate = _gate(request)
    await gate.expire_jobs_async()
    if gate.recovery_required:
        recovery = _busy_response(request, "recovery-required")
        if recovery is not None:
            return recovery
    _backup_phase(request, "backup-workspace")
    directory = gate.workspace()
    request.app.state.global_log.append(
        "info",
        "备份与恢复",
        "业务备份",
        "正在生成业务备份。",
        context={
            "eventType": "备份",
            "code": "BUSINESS_BACKUP_PREPARING",
            "phase": "backup-export",
            "stage": BACKUP_PHASES["backup-export"],
        },
    )
    try:
        archive = await gate.run_exclusive(
            create_archive,
            request.app.state.settings,
            directory,
            payload.password,
            progress=_backup_progress(request),
        )
        request.app.state.global_log.append(
            "success",
            "备份与恢复",
            "业务备份",
            "业务备份已生成。",
            context={
                "eventType": "备份",
                "code": "BUSINESS_BACKUP_GENERATED",
                "phase": "backup-export",
                "stage": BACKUP_PHASES["backup-export"],
            },
        )
        version = request.app.state.settings.version.replace("/", "-")
        filename = f"HomeOS-{version}.habackup"
        return FileResponse(
            archive,
            media_type="application/octet-stream",
            filename=filename,
            background=BackgroundTask(gate.cleanup_job, directory),
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"; '
                f"filename*=UTF-8''{quote(filename)}"
            },
        )
    except BackupError as error:
        await gate.cleanup_job_async(directory)
        return _backup_error_response(
            request,
            400,
            str(error),
            reason=str(error),
            persistence_state="备份未生成",
        )
    except Exception as error:
        await gate.cleanup_job_async(directory)
        cause = exception_context(error)
        request.state.diagnostic_trace = failure_trace(error)
        update_request_context(
            request,
            **cause,
            code="BACKUP_FAILED",
            reason=str(cause.get("causeReason") or "生成业务备份失败，请检查存储状态后重试。"),
            persistenceState="备份未生成",
        )
        raise


async def _inspect_failure(request: Request, gate, directory, error: Exception) -> JSONResponse:
    """检查失败的统一出口：清 workspace 并返回 400。

    非 ``BackupError``（清单字段类型异常等）也要清：解密后的载荷 + 解包文件可达数百 MB，
    留到下次启动才回收会撑爆磁盘；对外仍按「内容非法」返回 400，不泄露内部异常类型。
    """
    if isinstance(error, BackupError):
        detail = str(error)
    else:
        logger.warning("备份检查失败（已清理 workspace）", exc_info=True)
        detail = "备份内容无效或已损坏，无法检查。"
    await gate.cleanup_job_async(directory)
    if not isinstance(error, BackupError):
        cause = exception_context(error)
        request.state.diagnostic_trace = failure_trace(error)
        update_request_context(request, **cause)
    return _backup_error_response(
        request,
        400,
        detail,
        reason=detail,
        persistence_state="尚未恢复，原业务数据保持不变",
    )


@router.post("/inspect", status_code=200)
async def inspect_backup(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    require_same_origin_write(request)
    _backup_phase(request, "backup-admin-check")
    session_error = await _ensure_same_admin_session(request, user)
    if session_error is not None:
        return session_error
    busy = _busy_response(request)
    if busy is not None:
        return busy
    gate = _gate(request)
    await gate.expire_jobs_async()
    if gate.recovery_required:
        recovery = _busy_response(request, "recovery-required")
        if recovery is not None:
            return recovery
    password = unquote(request.headers.get("X-Backup-Password", "") or "")
    if not (8 <= len(password) <= 128):
        return _backup_error_response(
            request,
            400,
            "请提供 8–128 位备份密码。",
            code="BACKUP_FAILED",
            persistence_state="尚未恢复，原业务数据保持不变",
        )
    owner = _owner_key(request, user)
    if any(job.get("owner") == owner for job in gate.jobs.values()):
        await _drop_owner_jobs(gate, owner)
    _backup_phase(request, "backup-workspace")
    directory = gate.workspace()
    upload = directory / "upload.habackup"
    # 流式落盘而不是 ``await request.body()``：整包上限是 512MB，先整包读进内存等于让一次上传占掉 512MB（还得再复制一份），在家庭 NAS 上足以把进程压垮。这里边收边写、边累计限长，超限立刻断开——与 studio3d 导出包的处理方式一致。
    _backup_phase(request, "backup-upload")
    written = 0
    try:
        sink = await asyncio.to_thread(upload.open, "xb")
        try:
            async for chunk in request.stream():
                written += len(chunk)
                if written > MAX_ARCHIVE:
                    raise BackupError("备份文件超过 512 MB 限制。")
                await asyncio.to_thread(sink.write, chunk)
            await asyncio.to_thread(sink.flush)
            await asyncio.to_thread(os.fsync, sink.fileno())
        finally:
            await asyncio.to_thread(sink.close)
    except BackupError as error:
        await gate.cleanup_job_async(directory)
        return _backup_error_response(
            request,
            400,
            str(error),
            reason=str(error),
            persistence_state="尚未恢复，原业务数据保持不变",
        )
    except Exception as error:
        # 断开 / 磁盘写失败：清掉半截归档，别把 workspace 留成垃圾
        logger.warning("备份文件上传中断（已清理半截归档）written=%d", written, exc_info=True)
        await gate.cleanup_job_async(directory)
        cause = exception_context(error)
        request.state.diagnostic_trace = failure_trace(error)
        update_request_context(request, **cause, reason=str(cause.get("causeReason") or "备份文件上传中断，请重试。"))
        return _backup_error_response(
            request,
            400,
            "备份文件上传中断，请重试。",
            reason=str(cause.get("causeReason") or "备份文件上传中断，请重试。"),
            persistence_state="尚未恢复，原业务数据保持不变",
        )
    if written == 0:
        await gate.cleanup_job_async(directory)
        return _backup_error_response(
            request,
            400,
            "请选择备份文件。",
            persistence_state="尚未恢复，原业务数据保持不变",
        )
    try:
        preview = await durable_work(
            inspect_archive,
            request.app.state.settings,
            directory,
            password,
            progress=_backup_progress(request),
        )
    except Exception as error:
        return await _inspect_failure(request, gate, directory, error)
    ticket = uuid4().hex
    request.app.state.global_log.append(
        "success",
        "备份与恢复",
        "业务备份",
        "业务备份检查完成。",
        context={
            "eventType": "备份",
            "code": "BUSINESS_BACKUP_INSPECTED",
            "phase": "backup-inspect",
            "stage": BACKUP_PHASES["backup-inspect"],
        },
    )
    gate.jobs[ticket] = {
        "directory": directory,
        "preview": preview,
        "expiresAt": time.time() + JOB_TTL_SECONDS,
        "owner": owner,
        "passwordOk": True,
    }
    return {"ticket": ticket, **preview, "expiresIn": JOB_TTL_SECONDS}


@router.delete("/jobs/{ticket}", status_code=200)
async def cancel_inspection(
    ticket: str,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    require_same_origin_write(request)
    _backup_phase(request, "backup-admin-check")
    gate = _gate(request)
    job = await _job_for(request, user, ticket)
    if job:
        gate.jobs.pop(ticket, None)
        await gate.cleanup_job_async(job.get("directory"))
    elif ticket in gate.jobs:
        # 非本会话票据：不泄露是否存在，直接当作已清理。
        pass
    return {"ok": True}


@router.post("/restore", status_code=200)
async def restore_backup(
    payload: RestoreRequest,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    require_same_origin_write(request)
    _backup_phase(request, "backup-restore-check")
    prepared = await _restore_precheck(payload, request, user)
    if isinstance(prepared, JSONResponse):
        return prepared
    gate, job = prepared
    _backup_phase(request, "backup-admin-check")
    password_error = await verify_admin_password(request, user, payload.adminPassword)
    if password_error is not None:
        return password_error
    # 密码校验后、写入前再验一次，覆盖长时间停留在确认页的情况。
    session_error = await _ensure_same_admin_session(request, user)
    if session_error is not None:
        return session_error
    directory = job["directory"]
    gate.maintenance = True
    try:
        database = getattr(request.app.state, "database", None)
        await gate.run_exclusive(
            lambda: restore_business(
                request.app.state.settings,
                directory,
                dispose=(lambda: dispose_databases(request.app)) if database is not None else None,
                progress=_backup_progress(request),
            )
        )
        # 数据库已整体替换：重建系统配置 / 素材目录 / HA 连接等进程内缓存
        _backup_phase(request, "backup-resume")
        await refresh_runtime_after_restore(request.app)
        gate.jobs.pop(payload.ticket, None)
        await gate.cleanup_job_async(directory)
        await gate.prune_rollbacks_async()
        try:
            await request.app.state.global_log.append_async(
                "success",
                "系统后台",
                "备份",
                "全量业务数据（含账号、素材与数据库）已恢复；授权保持本机原样，中控设备需重新配对",
                context=update_request_context(
                    request,
                    finished=True,
                    code="BUSINESS_RESTORE_COMPLETED",
                    eventType="操作记录",
                    operation="恢复业务备份",
                    persistenceState="已提交",
                ),
            )
        except Exception:  # 恢复结果已落定，这条只是全局日志提示，不得因写日志失败把成功变成 5xx
            logger.warning("恢复成功后写全局日志提示失败（不影响恢复结果）", exc_info=True)
        return {"ok": True, "restored": True, "rePairDisplays": True}
    except BackupError as error:
        message = str(error) or "恢复失败，已保留原业务数据，请重新检查备份文件。"
        return _backup_error_response(
            request,
            400,
            message,
            reason=message,
            persistence_state="业务恢复未提交，原业务数据保持不变",
        )
    except Exception as error:
        # 客户端只拿到「恢复失败」这一句通用文案；真实原因（磁盘满 / 权限 /解密失败 / 迁移中断）必须留在服务端日志里，否则现场无从排查。
        logger.warning("全量业务数据恢复失败（已保留原业务数据）", exc_info=True)
        cause = exception_context(error)
        request.state.diagnostic_trace = failure_trace(error)
        update_request_context(
            request,
            **cause,
            code="BACKUP_FAILED",
            reason=str(cause.get("causeReason") or "恢复失败，已保留原业务数据，请重新检查备份文件。"),
            persistenceState="业务恢复未提交，原业务数据保持不变",
        )
        return _backup_error_response(
            request,
            400,
            "恢复失败，已保留原业务数据，请重新检查备份文件。",
            reason=str(cause.get("causeReason") or "恢复失败，已保留原业务数据，请重新检查备份文件。"),
            persistence_state="业务恢复未提交，原业务数据保持不变",
            extra={"persistenceState": "业务恢复未提交，原业务数据保持不变"},
        )
    finally:
        gate.maintenance = False
