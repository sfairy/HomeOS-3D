"""同机部署：商店首次管理员同步到主应用的共享令牌。

同机 ``docker-compose.yml`` 中商店与主应用共享 ``/data/client-keys`` 卷（商店可写、
主应用只读）。两侧都没有显式配置令牌时，商店生成随机令牌写入该卷，主应用启动时
读取同一文件 —— 默认 compose 开箱即用，且令牌每次部署随机、不写进镜像 / 仓库。

显式配置的环境变量（``STORE_HOMEOS_SYNC_TOKEN`` / ``HOMEOS_STORE_SYNC_TOKEN``）
始终优先，本模块不覆盖、也不落盘。
"""

from __future__ import annotations

import os
import secrets
from collections.abc import MutableMapping
from pathlib import Path

#: 共享卷里的令牌文件名（普通文件，权限 0600，仅同机两个容器可读）。
TOKEN_FILENAME = "store-homeos-sync-token"  # noqa: S105 — 令牌文件名，非凭据

STORE_TOKEN_ENV = "STORE_HOMEOS_SYNC_TOKEN"  # noqa: S105 — 环境变量名，非凭据
APP_TOKEN_ENV = "HOMEOS_STORE_SYNC_TOKEN"  # noqa: S105 — 环境变量名，非凭据


def token_path(client_keys_dir: Path) -> Path:
    return Path(client_keys_dir) / TOKEN_FILENAME


def _read_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _write_token(path: Path, token: str) -> bool:
    """原子写入令牌（0600）；失败只返回 False，交由调用方告警。"""
    staging = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        staging.write_text(token + "\n", encoding="utf-8")
        os.chmod(staging, 0o600)
        os.replace(staging, path)
        return True
    except OSError:
        try:
            staging.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def ensure_store_sync_token(
    environment: MutableMapping[str, str],
    client_keys_dir: Path,
) -> MutableMapping[str, str]:
    """商店侧：确保共享卷里有令牌，并注入 ``STORE_HOMEOS_SYNC_TOKEN``。"""
    if (environment.get(STORE_TOKEN_ENV) or "").strip():
        return environment
    path = token_path(client_keys_dir)
    token = _read_token(path)
    if not token:
        token = secrets.token_urlsafe(32)
        if not _write_token(path, token):
            print(
                f"管理员同步：无法写入共享令牌 {path}，首次初始化将不会同步到主应用。",
                flush=True,
            )
            return environment
    environment[STORE_TOKEN_ENV] = token
    return environment


def apply_store_sync_token(
    environment: MutableMapping[str, str],
    client_keys_dir: Path,
) -> MutableMapping[str, str]:
    """主应用侧：从共享卷读取商店生成的令牌（显式环境变量优先）。"""
    if (environment.get(APP_TOKEN_ENV) or "").strip():
        return environment
    token = _read_token(token_path(client_keys_dir))
    if token:
        environment[APP_TOKEN_ENV] = token
    return environment
