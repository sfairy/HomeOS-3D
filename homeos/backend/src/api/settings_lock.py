"""设置锁（访问 PIN）的后端实现。

## 为什么必须放后端

前端把 PIN 明文写进布局（``layoutConfig.settingsLock.pin``）有两个问题：

1. **泄露**：布局会随 ``GET /config/project/*``、``/config/all/export``、备份包流转，
   任何能读到布局的人都能看到 PIN；测试/排障脚本、第三方集成也算"能读到"。
2. **可绕过**：判定是 ``pin === layoutConfig.settingsLock.pin``，改一个前端变量就通过。

改成后端只存 argon2 哈希、判定在服务端完成后，上面两条都不再成立；位数也不再由
``pin.length`` 暗示（校验一律按 4–6 位接受，前端圆点固定 6 个）。

## 存储

``runtime_kv`` 键 ``settings_lock``：``{"enabled": bool, "pin_hash": str, "fail_count": int}``。
解锁凭证另存 ``settings_unlock:<会话哈希>``，30 分钟有效 —— 不放 Cookie，
避免与「注销即失效」的会话语义混淆。
"""

from __future__ import annotations

import time
from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field

from .router import NestRouter
from ..dependencies import CurrentUser, DatabaseSession, OwnerOnlyUser
from ..platform.core.db.runtime_kv import (
    delete_runtime_kv,
    load_runtime_kv,
    persist_runtime_kv,
    prune_runtime_kv,
)
from ..platform.core.http.errors import bad_request
from ..platform.security.login_limiter import LoginAttemptLimiter, retry_after_headers
from ..platform.security.passwords import hash_password, verify_password
from ..platform.security.session_store import session_token_hash

router = NestRouter(prefix="/settings-lock", tags=["settings-lock"])

#: ``runtime_kv`` 键：锁定开关 + PIN 哈希。
SETTINGS_LOCK_KEY = "settings_lock"
#: 解锁凭证前缀（后接会话令牌哈希）。
UNLOCK_KEY_PREFIX = "settings_unlock:"
#: 解锁有效期（秒）。够走完一整轮设置修改，又不至于长时间敞开。
UNLOCK_TTL_SECONDS = 30 * 60
#: PIN 长度区间（纯数字）。与前端提示保持一致。
PIN_MIN_LENGTH = 4
PIN_MAX_LENGTH = 6

#: 失败计数：5 次 / 5 分钟 → 封 10 分钟。与登录失败同一量级。
_PIN_LIMITER = LoginAttemptLimiter(max_failures=5, window_seconds=300, block_seconds=600)


class PinPayload(BaseModel):
    pin: str = Field(min_length=PIN_MIN_LENGTH, max_length=PIN_MAX_LENGTH)
    old_pin: str | None = Field(default=None, max_length=PIN_MAX_LENGTH)


class TogglePayload(BaseModel):
    enabled: bool


def _pin_is_valid(pin: str) -> bool:
    return isinstance(pin, str) and PIN_MIN_LENGTH <= len(pin) <= PIN_MAX_LENGTH and pin.isdigit()


def _load_state(request: Request, database) -> dict[str, Any]:
    state = load_runtime_kv(database, SETTINGS_LOCK_KEY)
    if not isinstance(state, dict):
        return {"enabled": False, "pin_hash": "", "fail_count": 0}
    return {
        "enabled": bool(state.get("enabled")),
        "pin_hash": str(state.get("pin_hash") or ""),
        "fail_count": int(state.get("fail_count") or 0),
    }


def _save_state(request: Request, state: dict[str, Any]) -> None:
    persist_runtime_kv(request.app.state.database.session_factory, SETTINGS_LOCK_KEY, state)


def _session_key(request: Request) -> str:
    token = request.cookies.get(request.app.state.settings.cookie_name, "") or ""
    return session_token_hash(token)[:32] if token else "anon"


def _prune_stale_grants(request: Request) -> None:
    """清掉过期 / 无法解析的解锁凭证。

    凭证键按 ``session_token_hash`` 派生 —— **每登录一次就是一个新键**，而且令牌
    轮换后旧键永远不会再被读到。只写不清，``runtime_kv`` 会随登录次数线性增长
    （每次登录一行，几年后上千行），且全是永不读取的死数据。
    """
    now = time.time()
    prune_runtime_kv(
        request.app.state.database.session_factory,
        UNLOCK_KEY_PREFIX,
        keep=lambda value: isinstance(value, (int, float)) and float(value) > now,
    )


def _write_unlock(request: Request, until: float) -> None:
    """写入 / 撤销本会话的解锁凭证。``until <= 0`` 视为撤销（删行而不是置零）。"""
    key = UNLOCK_KEY_PREFIX + _session_key(request)
    if until <= 0:
        delete_runtime_kv(request.app.state.database.session_factory, key)
        return
    persist_runtime_kv(request.app.state.database.session_factory, key, until)
    # 顺带清一次历史残骸：撤销 / 续期都是低频操作，O(现有行数) 的扫描可以忽略。
    _prune_stale_grants(request)


def unlock_grant_until(request: Request, database) -> float:
    """当前会话的解锁截止时刻（0 表示未解锁）。供其它写端点复用。"""
    value = load_runtime_kv(database, UNLOCK_KEY_PREFIX + _session_key(request))
    try:
        return float(value or 0)
    except (TypeError, ValueError):  # fmt: skip
        return 0.0


def require_settings_unlocked(request: Request, database) -> None:
    """设置类写端点的门禁：锁未启用时放行；启用后要求先 ``POST /settings-lock/verify``。

    仅覆盖「纯设置」写端点（系统参数、方案导入）。布局保存不在此列：3D 编辑器与
    仪表盘编辑走的是同一条 ``/config/project/*``，套上这道门会把编辑器锁死。
    """
    state = _load_state(request, database)
    if not state["enabled"]:
        return
    if unlock_grant_until(request, database) > time.time():
        return
    unauthorised_settings_locked()


def unauthorised_settings_locked() -> None:
    """统一的 401：前端据此弹 PIN 面板而不是跳登录页（错误码区分）。"""
    raise HTTPException(
        status_code=401,
        detail={"code": "SETTINGS_LOCKED", "message": "请先输入访问 PIN 解锁设置。"},
    )


@router.get("/status")
async def lock_status(request: Request, database: DatabaseSession, user: CurrentUser) -> dict[str, Any]:
    """锁定状态。绝不返回 PIN 或其哈希。"""
    state = _load_state(request, database)
    return {
        "enabled": state["enabled"],
        "hasPin": bool(state["pin_hash"]),
        "unlocked": unlock_grant_until(request, database) > time.time(),
    }


@router.put("/pin")
async def set_pin(payload: PinPayload, request: Request, database: DatabaseSession, user: OwnerOnlyUser) -> dict:
    """设置 / 修改 PIN。已有 PIN 时必须提供 ``oldPin``。"""
    if not _pin_is_valid(payload.pin):
        bad_request("PIN 必须是 4–6 位数字")
    state = _load_state(request, database)
    if state["pin_hash"]:
        old_pin = str(payload.old_pin or "")
        try:
            old_ok = bool(old_pin) and verify_password(old_pin, state["pin_hash"])
        except Exception:
            old_ok = False
        if not old_ok:
            raise HTTPException(
                status_code=401,
                detail={"code": "SETTINGS_PIN_INVALID", "message": "当前 PIN 不正确。"},
            )
    state["pin_hash"] = hash_password(payload.pin)
    state["fail_count"] = 0
    # 设置 PIN 不等于启用：启用是单独一步，避免「设完就锁住自己」。
    _save_state(request, state)
    return {"success": True, "enabled": state["enabled"]}


@router.put("/enabled")
async def set_enabled(payload: TogglePayload, request: Request, database: DatabaseSession, user: OwnerOnlyUser) -> dict:
    """启用 / 停用设置锁。启用前必须已设置 PIN。"""
    state = _load_state(request, database)
    if payload.enabled and not state["pin_hash"]:
        bad_request("请先设置 4–6 位访问 PIN，再开启设置锁")
    state["enabled"] = bool(payload.enabled)
    _save_state(request, state)
    if not payload.enabled:
        # 停用后清掉解锁凭证，避免"停用再启用"绕过 PIN。
        _write_unlock(request, 0)
    return {"success": True, "enabled": state["enabled"]}


@router.post("/verify")
async def verify_pin(payload: PinPayload, request: Request, database: DatabaseSession, user: CurrentUser) -> dict:
    """校验 PIN 并签发短期解锁凭证。失败按「用户 + 会话」限流。

    ``user`` 是 ORM 的 ``User`` 对象（``dependencies.CurrentUser``），**不是字典** ——
    这里曾经写成 ``user.get("userId")``，于是每次校验都 ``AttributeError`` → 500。
    后果比「报错」严重得多：``PUT /pin`` 与 ``PUT /enabled`` 都正常，用户可以打开
    设置锁，然后**再也解不开**（没有任何一条路径能签发凭证）。
    """
    key = f"{user.id}:{_session_key(request)}"
    if _PIN_LIMITER.blocked(key):
        raise HTTPException(
            status_code=429,
            detail={"code": "TOO_MANY_ATTEMPTS", "message": "尝试次数过多，请稍后再试。"},
            headers=retry_after_headers(_PIN_LIMITER.retry_after(key)),
        )
    state = _load_state(request, database)
    until = time.time() + UNLOCK_TTL_SECONDS
    if not state["enabled"]:
        # 未启用锁定：任何输入都视为通过（前端据此直接进设置）。
        _write_unlock(request, until)
        return {"success": True, "enabled": False, "unlockedUntil": until}
    try:
        ok = bool(state["pin_hash"]) and verify_password(payload.pin, state["pin_hash"])
    except Exception:
        ok = False
    if not ok:
        _PIN_LIMITER.record_failure(key)
        raise HTTPException(
            status_code=401,
            detail={"code": "SETTINGS_PIN_INVALID", "message": "PIN 不正确。"},
        )
    _PIN_LIMITER.reset(key)
    _write_unlock(request, until)
    return {"success": True, "enabled": True, "unlockedUntil": until}


@router.post("/lock")
async def lock_now(request: Request, database: DatabaseSession, user: CurrentUser) -> dict:
    """立即重新锁定（清掉本会话的解锁凭证）。"""
    _write_unlock(request, 0)
    return {"success": True}


__all__ = [
    "SETTINGS_LOCK_KEY",
    "UNLOCK_KEY_PREFIX",
    "require_settings_unlocked",
    "router",
    "unlock_grant_until",
]
