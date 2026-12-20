"""授权门禁的路径豁免与开关判定。

``LicenseService`` 只负责状态机 + 能力判定 + 在线续租；「哪些路径未激活时仍可访问」
由本模块维护：``LICENSE_EXEMPT_EXACT``（精确匹配的引导/登录/公共配置路径）、
``LICENSE_EXEMPT_LICENSE_PATHS``（授权接口逐条枚举）、``LICENSE_EXEMPT_STATIC_*``
（前端产物挂载前缀/根文件）。静态产物必须整体豁免，否则 SPA 外壳拉不到 JS/CSS 会白屏，
激活页也渲染不出来 —— 死锁。真正的资源访问控制在登录门禁
（``bootstrap/studio_shell.py`` 的 ``ProtectAssetsMiddleware``）。
"""

from __future__ import annotations

from ...platform.core.http.frontend_static import (
    FRONTEND_ASSET_SUFFIXES,
    FRONTEND_STATIC_MOUNT_PREFIXES,
    FRONTEND_STATIC_ROOT_FILES,
    is_frontend_static_path,
    is_spa_document_path,
)

#: 授权严格路径豁免（精确匹配）。
LICENSE_EXEMPT_EXACT = frozenset(
    {
        "/health",
        "/health/live",
        "/health/ready",
        "/metrics",
        "/api/v1/setup/status",
        "/api/v1/setup/store-admin",
        "/api/v1/auth/register",
        "/api/v1/auth/verification",
        "/api/v1/auth/login",
        "/api/v1/auth/logout",
        "/api/v1/auth/me",
        "/api/v1/auth/password/reset",
        "/api/v1/system/config/public",
        "/api/v1/public/config",
        "/",
        "/login",
        "/register",
        "/reset-password",
        "/activate",
        "/license-recovery",
        "/3d-studio",
        "/studio/editor",
    }
)

#: 授权接口豁免（逐条枚举，不再按前缀放行）。
LICENSE_EXEMPT_LICENSE_PATHS = frozenset(
    {
        "/api/v1/license/status",
        "/api/v1/license/availability",
        "/api/v1/license/activate",
        "/api/v1/license/reactivate",
        "/api/v1/license/retry",
        "/api/v1/logs/public-events",
        "/api/v1/logs/public-metrics",
    }
)

#: 前端产物挂载前缀（取值自 ``platform/core/frontend_static.py``）。
LICENSE_EXEMPT_STATIC_PREFIXES = FRONTEND_STATIC_MOUNT_PREFIXES

#: 租约刚过期（宽限窗口内）GET/HEAD 仍可读的业务路径（按路径段边界匹配）。
LICENSE_EXPIRED_GRACE_PREFIXES: tuple[str, ...] = (
    "/api/v1/entities",
    "/api/v1/ha",
    "/api/v1/ws",
    "/api/v1/modules/interaction3d",
    "/api/v1/events",
    "/api/v1/projects",
    "/api/v1/security",
    "/api/v1/weather",
    "/api/v1/public/config",
)

#: 宽限期内允许的**写请求**：仅设备控制/纯查询型 POST 的精确白名单。
#: 项目编辑、安防配置/布撤防、HA 集成配置、事件写入等一律拒绝。
LICENSE_EXPIRED_GRACE_WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
LICENSE_EXPIRED_GRACE_WRITE_PATHS: frozenset[str] = frozenset(
    {
        "/api/v1/services/call",
        "/api/v1/services/batch",
        "/api/v1/ha/services/call",
        "/api/v1/modules/interaction3d/control",
        # 批量查询用 POST，属于只读语义。
        "/api/v1/entities/batch/get",
        "/api/v1/ha/media/browse",
    }
)

#: WebSocket 通道：宽限期内必须能连（否则面板只剩静态壳）。
LICENSE_EXPIRED_GRACE_WS_PREFIXES: tuple[str, ...] = (
    "/api/v1/ws",
    "/socket.io",
    "/api/v1/embed-proxy",
    "/api/v1/ha/webrtc-ws",
)


def matches_path_prefix(path: str, prefixes: tuple[str, ...]) -> bool:
    """按路径段边界判断前缀：``/api/v1/services/callxxx`` 不会被 ``/api/v1/services/call`` 误放。"""
    for prefix in prefixes:
        normalized = prefix.rstrip("/")
        if path == normalized or path.startswith(normalized + "/"):
            return True
    return False


def is_expired_grace_path(path: str, method: str = "GET") -> bool:
    """租约过期宽限期也放行的范围（只放读与设备控制写）。

    - GET/HEAD：放行既有只读/实时业务前缀（按路径段边界）；
    - 写请求：只放行显式设备控制白名单精确路径；
    - 其余写请求（项目/安防/集成配置/事件写入等）一律拒绝。
    """
    if path in LICENSE_EXEMPT_EXACT:
        return True
    if path in LICENSE_EXEMPT_LICENSE_PATHS:
        return True
    normalized_method = (method or "GET").upper()
    normalized_path = path.rstrip("/") or "/"
    if normalized_method in ("GET", "HEAD"):
        return matches_path_prefix(normalized_path, LICENSE_EXPIRED_GRACE_PREFIXES)
    if normalized_method in LICENSE_EXPIRED_GRACE_WRITE_METHODS:
        return normalized_path in LICENSE_EXPIRED_GRACE_WRITE_PATHS
    return False


#: 根路径前端产物（PWA 与图标）。
LICENSE_EXEMPT_STATIC_FILES = FRONTEND_STATIC_ROOT_FILES

#: 展示页前缀豁免（``/display/{project_id}``、``/homeos/{name}``）。
LICENSE_EXEMPT_PREFIXES = ("/display/", "/homeos/")
#: 第三方回调豁免（自校验签名）。
LICENSE_EXEMPT_CALLBACK_PREFIXES = ("/api/v1/channels/wecom/callback",)


def is_license_exempt_path(path: str, method: str = "GET", accept: str = "") -> bool:
    """判断某请求路径是否豁免授权门禁。

    精确白名单 / 授权接口白名单一律豁免；静态产物与 SPA 文档导航仅在 GET/HEAD 下豁免。
    ``accept`` 只在 HTTP 请求里传，WebSocket 握手不传 —— 不会被文档导航规则绕过。
    """
    if path in LICENSE_EXEMPT_EXACT or path in LICENSE_EXEMPT_LICENSE_PATHS:
        return True
    if path.startswith(LICENSE_EXEMPT_PREFIXES):
        return True
    if path.startswith(LICENSE_EXEMPT_CALLBACK_PREFIXES):
        return True
    if method not in ("GET", "HEAD"):
        return False
    if is_frontend_static_path(path):
        return True
    return "text/html" in accept.lower() and is_spa_document_path(path)


#: 前端产物后缀（门禁告警判据，见 ``bootstrap/middleware.py``）。
ASSET_SUFFIXES = FRONTEND_ASSET_SUFFIXES

__all__ = [
    "ASSET_SUFFIXES",
    "LICENSE_EXEMPT_EXACT",
    "LICENSE_EXEMPT_LICENSE_PATHS",
    "LICENSE_EXEMPT_PREFIXES",
    "LICENSE_EXEMPT_STATIC_FILES",
    "LICENSE_EXEMPT_STATIC_PREFIXES",
    "LICENSE_EXPIRED_GRACE_PREFIXES",
    "LICENSE_EXPIRED_GRACE_WRITE_PATHS",
    "LICENSE_EXPIRED_GRACE_WS_PREFIXES",
    "is_expired_grace_path",
    "is_license_exempt_path",
    "matches_path_prefix",
]
