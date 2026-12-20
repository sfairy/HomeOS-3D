"""商店首次管理员向同机主应用的一次性账号同步（纯 core 模块，不依赖 api 层）。

安全约束：
- 仅在商店**首次创建管理员**之后调用一次，不在登录路径重复同步；
- 只传输 argon2id 口令哈希（``passwordHash``），不传输明文口令；
- 目标地址只允许回环地址（HTTP）或 HTTPS，避免明文过网。
"""

from __future__ import annotations

import ipaddress
import logging
from urllib.parse import urlparse

import httpx

logger = logging.getLogger("src.core.account_sync")


def sync_base_allowed(base_url: str) -> bool:
    """仅允许回环 HTTP 或任意 HTTPS 目标。"""
    try:
        parsed = urlparse((base_url or "").strip())
    except ValueError:
        return False
    if parsed.scheme == "https":
        return bool(parsed.hostname)
    if parsed.scheme != "http" or not parsed.hostname:
        return False
    host = parsed.hostname.strip("[]").lower()
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _sync_admin_to_homeos(
    settings,
    *,
    username: str,
    email: str,
    password_hash: str,
) -> None:
    """把首次创建的管理员同步为同机主应用（8801）账号。

    未配置地址或令牌时静默跳过；目标不满足回环/HTTPS 约束时拒绝并记日志；
    主应用不可达 / 已初始化 / 已有同账号都只记日志，不阻断商店初始化。
    """
    base = (getattr(settings, "homeos_app_url", "") or "").strip().rstrip("/")
    token = (getattr(settings, "homeos_sync_token", "") or "").strip()
    if not base or not token:
        logger.info("未配置主应用同步，跳过 8801 账号同步 username=%s", username)
        return
    if not sync_base_allowed(base):
        logger.warning(
            "拒绝向非回环/非 HTTPS 地址同步管理员账号（仅允许回环 HTTP 或 HTTPS）：%s",
            base,
        )
        return
    try:
        with httpx.Client(timeout=5.0) as client:
            response = client.post(
                f"{base}/api/v1/setup/store-admin",
                json={"username": username, "email": email, "passwordHash": password_hash},
                headers={"X-HomeOS-Store-Sync-Token": token},
            )
    except httpx.HTTPError as error:
        logger.warning("同步管理员到主应用失败：无法连接 %s（%s）", base, error)
        return
    if response.status_code >= 400:
        logger.warning(
            "同步管理员到主应用被拒 status=%s body=%s",
            response.status_code,
            response.text[:200],
        )
        return
    try:
        data = response.json()
    except ValueError:
        data = {}
    if isinstance(data, dict) and data.get("created"):
        logger.info("商店管理员已同步为主应用账号 username=%s", username)
    else:
        logger.info("主应用已存在账号或已初始化，跳过同步 username=%s result=%s", username, data)


#: 兼容公开函数名。
sync_admin_to_homeos = _sync_admin_to_homeos

__all__ = ["sync_admin_to_homeos", "sync_base_allowed"]
