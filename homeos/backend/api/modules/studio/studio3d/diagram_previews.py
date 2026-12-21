"""自动导图预览：私有暂存、保存后发布、过期清理与历史预览校验。

对应上游 0.9.6 ``diagram_previews.py``。自动导图在仪表盘尚未保存前只写入
``<exports>/.diagram-previews/<token>/files``（私有暂存），文档里以
``studio3d-preview:<token>/<filename>`` 引用；保存草稿时经
:func:`resolve_document_previews` 换成正式路径，并在同一把素材写锁内由
:func:`commit_diagram_save` 原子发布到 ``exports/<folder>``，同时写一条
``diagram_save_receipts`` 作为保存回执。
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import stat
import time
from collections.abc import Iterable
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete

from .export_service import scan_usages
from .projects.schema import DiagramSaveReceipt
from ....platform.http.resource_publication import replace_export_directory

logger = logging.getLogger("homeos.studio3d.diagram_previews")

PREFIX = "studio3d-preview:"
TOKEN = re.compile(r"[0-9a-f]{32}")
PREVIEW_LIFETIME = 86400
RECEIPT_TABLE = "diagram_save_receipts"
PREVIEW_DIRNAME = ".diagram-previews"

_INVALID_NAME_CHARACTERS = '<>:"/\\|?*'


def _folder(name: Any) -> str:
    if (
        not isinstance(name, str)
        or not name
        or name in {".", ".."}
        or name.startswith(".")
        or name.endswith((".", " "))
        or any(character in _INVALID_NAME_CHARACTERS for character in name)
        or any(ord(character) < 32 or ord(character) == 127 for character in name)
        or len(name.encode("utf-8")) > 180
        or Path(name).name != name
    ):
        raise ValueError("导图文件夹名称无效。")
    return name


def _write_record(path: Path, record: dict[str, Any]) -> None:
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as file:
        json.dump(record, file, ensure_ascii=False)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)


def _identity(path: Path) -> list[int] | None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError("导图目录必须是真实目录。")
    return [info.st_dev, info.st_ino, info.st_mtime_ns]


def _preview(root: Path, token: str) -> Path:
    if not isinstance(token, str) or not TOKEN.fullmatch(token):
        raise HTTPException(422, detail="导图预览编号无效。")
    parent = root / PREVIEW_DIRNAME
    directory = parent / token
    if parent.is_symlink() or directory.is_symlink():
        raise ValueError("导图暂存目录无效。")
    return directory


def _preview_expired(message: str = "导图预览已失效，请重新生成。") -> HTTPException:
    return HTTPException(409, detail={"code": "DIAGRAM_PREVIEW_EXPIRED", "message": message})


def stage_export(root: Path, staging: Path, folder: str, project_id: str, user_id: str, images: list[str]) -> str:
    """把已经解压好的暂存目录登记为私有导图预览，返回 32 位预览编号。"""
    folder_name = _folder(folder)
    token = uuid4().hex
    directory = _preview(root, token)
    try:
        directory.mkdir(mode=0o700, parents=True)
        for path in staging.iterdir():
            if path.is_file():
                with path.open("rb") as file:
                    os.fsync(file.fileno())
        os.replace(staging, directory / "files")
        _write_record(
            directory / "meta.json",
            {
                "project": project_id,
                "user": user_id,
                "folder": folder_name,
                "images": sorted(set(images)),
                "original": _identity(root / folder_name),
                "createdAt": time.time(),
            },
        )
        return token
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise


def _metadata(root: Path, token: str, user_id: str, project_id: str | None) -> dict[str, Any]:
    directory = _preview(root, token)
    try:
        meta = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise _preview_expired("导图预览已过期，请重新生成。") from None
    if not isinstance(meta, dict):
        raise _preview_expired("导图预览已过期，请重新生成。")
    if meta.get("user") != user_id or (
        project_id is not None and meta.get("project") != project_id
    ):
        raise HTTPException(403, detail="当前项目或账号无权使用此导图预览。")
    folder_name = _folder(meta.get("folder"))
    if "published" in meta:
        try:
            current = _identity(root / folder_name)
        except ValueError:
            current = None
        if current != meta.get("published"):
            raise HTTPException(409, detail="已保存的导图有新版本，请重新生成。")
    try:
        os.utime(directory / "meta.json", None)
    except OSError:
        raise _preview_expired("导图预览已过期，请重新生成。") from None
    return meta


def preview_file(
    root: Path, token: str, filename: str, user_id: str, *, project_id: str | None = None
) -> Path:
    directory = _preview(root, token)
    meta = _metadata(root, token, user_id, project_id)
    images = meta.get("images") or []
    if filename not in images or Path(filename).name != filename:
        raise HTTPException(404, detail="暂存图片不存在。")
    folder = _folder(meta.get("folder"))
    base = root / folder if "published" in meta else directory / "files"
    path = base / filename
    if base.is_symlink() or not base.is_dir() or path.is_symlink() or not path.is_file():
        raise HTTPException(404, detail="暂存图片不存在。")
    return path


def require_history_preview(root: Path, asset_id: str, project_id: str, user_id: str) -> None:
    token, _, filename = asset_id[len(PREFIX) :].partition("/")
    try:
        preview_file(root, token, filename, user_id, project_id=project_id)
    except HTTPException as error:
        if error.status_code not in (404, 409):
            raise
        raise _preview_expired() from None


def retain_previews(root: Path, tokens: Iterable[str], project_id: str, user_id: str) -> list[str]:
    """续期一批预览（编辑器打开期间定时调用），返回仍有效的预览编号。"""
    retained: list[str] = []
    for token in tokens:
        try:
            directory = _preview(root, token)
            _metadata(root, token, user_id, project_id)
            meta_path = directory / "meta.json"
            meta_path.touch()
            retained.append(token)
        except (HTTPException, ValueError, OSError):
            continue
    return retained


def collect_preview_tokens(document: Any) -> list[str]:
    """收集文档里 ``studio3d-preview:<token>/...`` 引用的全部预览编号。"""
    tokens: list[str] = []

    def visit(node: Any, depth: int = 0) -> None:
        if depth > 64:
            return
        if isinstance(node, dict):
            for key, value in node.items():
                if (
                    isinstance(value, str)
                    and key.lower().endswith("assetid")
                    and value.startswith(PREFIX)
                ):
                    token, _, _ = value[len(PREFIX) :].partition("/")
                    if TOKEN.fullmatch(token) and token not in tokens:
                        tokens.append(token)
                    continue
                if isinstance(value, (dict, list)):
                    visit(value, depth + 1)
        elif isinstance(node, list):
            for item in node:
                if isinstance(item, (dict, list)):
                    visit(item, depth + 1)

    visit(document)
    return tokens


@contextmanager
def diagram_write_guard(app: Any):
    """自动导图发布与仪表盘草稿共享同一把素材写锁。"""
    catalog = getattr(app.state, "asset_catalog", None)
    lock = getattr(catalog, "mutation_lock", None)
    if lock is None:
        yield
        return
    with lock:
        yield


def resolve_document_previews(document: dict, settings: Any, project_id: str, user_id: str) -> dict[str, dict]:
    """把请求副本里的私有预览 id 换成正式 ``studio3d:<folder>/<filename>``，返回待发布预览。"""
    root = Path(settings.studio3d_exports_dir)
    pending: dict[str, dict] = {}

    def visit(node: Any, depth: int = 0) -> None:
        if depth > 64:
            return
        if isinstance(node, list):
            for child in node:
                visit(child, depth + 1)
            return
        if not isinstance(node, dict):
            return
        for key, value in list(node.items()):
            if (
                isinstance(value, str)
                and key.lower().endswith("assetid")
                and value.startswith(PREFIX)
            ):
                token, _, filename = value[len(PREFIX) :].partition("/")
                meta = pending.get(token)
                if meta is None:
                    meta = _metadata(root, token, user_id, project_id)
                    pending[token] = meta
                if filename not in (meta.get("images") or []):
                    raise HTTPException(422, detail="导图预览缺少所选图片。")
                node[key] = f"studio3d:{meta['folder']}/{filename}"
                continue
            if isinstance(value, (dict, list)):
                visit(value, depth + 1)

    visit(document)
    return pending


def _removed_asset_conflict(database, folder: str, existing: set[str], incoming: set[str]) -> str | None:
    removed = sorted(existing - incoming)
    if not removed:
        return None
    try:
        usages = scan_usages(database, folder)
    except HTTPException:
        usages = []
    if not usages:
        return None
    # scan_usages 只能证明整个文件夹被引用；再确认被移除的图片是否真的被引用。
    removed_ids = {f"studio3d:{folder}/{name}" for name in removed}
    from .draft_refs import project_ids_referencing_assets
    from ...settings.ui_config.global_popups import global_popups

    indexed_projects = project_ids_referencing_assets(database, removed_ids)
    if indexed_projects is not None:
        referenced = bool(indexed_projects)
    else:
        from ...dashboard.panel.asset_refs import saved_project_documents

        referenced = any(_contains_any(saved_document, removed_ids) for _, saved_document in saved_project_documents(database))
    if not referenced and _contains_any({"customPopups": global_popups(database)}, removed_ids):
        referenced = True
    return removed[0] if referenced else None


def _contains_any(value: Any, needles: set[str]) -> bool:
    if isinstance(value, dict):
        return any(_contains_any(item, needles) for item in value.values())
    if isinstance(value, list):
        return any(_contains_any(item, needles) for item in value)
    return isinstance(value, str) and value in needles


def commit_diagram_save(
    settings: Any,
    database,
    catalog: Any,
    pending: dict[str, dict],
    project_id: str,
) -> None:
    """把本次保存引用的私有预览原子发布为正式导图文件夹，并记录保存回执。"""
    if not pending:
        return
    root = Path(settings.studio3d_exports_dir)
    prepared: list[tuple[str, dict[str, Any], Path, Path]] = []
    for token, meta in pending.items():
        directory = _preview(root, token)
        files = directory / "files"
        if not files.is_dir():
            raise _preview_expired()
        folder = str(meta.get("folder") or "")
        _folder(folder)
        target = root / folder
        if _identity(target) != meta.get("original"):
            raise HTTPException(
                409,
                detail={"code": "DIAGRAM_PREVIEW_STALE", "message": "原导图已更新，请重新生成后保存。"},
            )
        existing = {
            path.name for path in target.iterdir() if path.is_file() and not path.is_symlink()
        } if target.is_dir() else set()
        incoming = {path.name for path in files.iterdir() if path.is_file()}
        conflict = _removed_asset_conflict(database, folder, existing, incoming)
        if conflict is not None:
            raise HTTPException(
                409,
                detail={
                    "code": "STUDIO3D_EXPORT_IN_USE",
                    "assets": [f"studio3d:{folder}/{conflict}"],
                    "message": f"仍有控件或户型引用将被移除的图片 {conflict}，请先替换引用。",
                },
            )
        prepared.append((token, meta, files, target))

    transaction_id = uuid4().hex
    published: list[tuple[str, Path]] = []
    try:
        for token, _meta, files, target in prepared:
            staging = root / f".export-{uuid4().hex}"
            staging.mkdir(mode=0o700)
            for source in files.iterdir():
                if source.is_file():
                    shutil.copy2(source, staging / source.name)
            replace_export_directory(staging, target)
            published.append((token, target))
        database.add(
            DiagramSaveReceipt(
                transaction_id=transaction_id,
                project_id=project_id,
                payload_json=json.dumps(
                    [
                        {"token": token, "folder": meta.get("folder"), "images": meta.get("images") or []}
                        for token, meta, _, _ in prepared
                    ],
                    ensure_ascii=False,
                ),
                state="published",
            )
        )
        database.flush()
    except BaseException:
        database.execute(
            delete(DiagramSaveReceipt).where(DiagramSaveReceipt.transaction_id == transaction_id)
        )
        raise

    # 发布后登记素材目录、清理预览暂存。
    if catalog is not None:
        for _token, meta, _files, target in prepared:
            folder = meta.get("folder")
            images = meta.get("images") or []
            for name in images:
                try:
                    catalog.register_studio3d_export(folder, target / name)
                except Exception:
                    logger.warning("登记自动导图素材失败：%s/%s", folder, name, exc_info=True)
    for token, _, _, _ in prepared:
        try:
            directory = _preview(root, token)
            shutil.rmtree(directory, ignore_errors=True)
        except (HTTPException, ValueError, OSError):
            continue


def prune_previews(root: Path, now: float | None = None) -> int:
    """清理超过有效期的私有导图预览目录及无主保存回执。"""
    base = root / PREVIEW_DIRNAME
    if not base.is_dir():
        return 0
    current = time.time() if now is None else now
    removed = 0
    for directory in list(base.iterdir()):
        try:
            if directory.is_symlink() or not directory.is_dir():
                continue
            meta_path = directory / "meta.json"
            # 续期只 touch meta.json（见 _metadata / retain_previews），目录 mtime 在内部文件变动后不可靠。
            try:
                last_used = meta_path.stat().st_mtime if meta_path.is_file() else directory.stat().st_mtime
            except OSError:
                continue
            if current - last_used < PREVIEW_LIFETIME:
                continue
            shutil.rmtree(directory, ignore_errors=True)
            removed += 1
        except OSError:
            continue
    try:
        if not any(base.iterdir()):
            base.rmdir()
    except OSError:
        pass
    return removed


def recover_diagram_saves(settings: Any, database=None) -> None:
    """启动期清理残留的发布临时目录与过期预览。"""
    root = Path(settings.studio3d_exports_dir)
    if root.is_dir():
        for path in list(root.iterdir()):
            if path.name.startswith(".export-") and path.is_dir() and not path.is_symlink():
                shutil.rmtree(path, ignore_errors=True)
    prune_previews(root)


__all__ = [
    "PREFIX",
    "PREVIEW_LIFETIME",
    "RECEIPT_TABLE",
    "collect_preview_tokens",
    "commit_diagram_save",
    "diagram_write_guard",
    "prune_previews",
    "recover_diagram_saves",
    "require_history_preview",
    "resolve_document_previews",
    "retain_previews",
    "stage_export",
]
