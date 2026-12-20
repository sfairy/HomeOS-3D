"""会话身份与查看者范围：请求级数据库会话、登录用户解析与查看者授权钩子。

路由层的 FastAPI 依赖（``dependencies.py``）与领域层的长连接复检（媒体代理 / 摄像头流）
共用这里的实现；放在 platform 是为了让领域层不必反向依赖请求面模块。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from .auth_context import authenticate_session, resolve_restrictions
from .entity_access import is_entity_allowed
from ..core.db.models import User
from ..core.http.errors import api_error, forbidden


def get_database_session(request: Request):
    yield from request.app.state.database.sessions()


DatabaseSession = Annotated[Session, Depends(get_database_session)]


def resolve_session_user(
    request: Request,
    response: Response,
    database: DatabaseSession,
    *,
    refresh: bool = True,
    read_only: bool = False,
) -> User | None:
    """解析当前用户（ORM 实体）：homeos-3d 的 DB 会话（``sessions`` 表）。

    解析 / 续期 / 回写 Cookie 的唯一实现在 ``security.auth_context.authenticate_session``
    —— 与 ``get_current_user`` 共用同一份逻辑与同一个会话生存期配置。

    ``refresh=False`` 表示**只校验、不续期**：长连接（摄像头流、媒体代理）逐帧复检时
    如果每次都续期，一条开着不动的流就能把会话永远吊活。调用方通常在 worker 线程里用
    临时 ``Response`` 承接 Cookie 写入，续期结果本来也回不到浏览器。
    """
    user = authenticate_session(request, response, database, refresh=refresh, read_only=read_only)
    if user is not None:
        context = getattr(request.state, "log_context", None)
        if context is not None:
            context["actor"] = user.username
    return user


@dataclass(frozen=True)
class ViewerPrincipal:
    """当前查看者身份。

    配对码机制移除后，展示页（`/display/*`、`/homeos/*`）与编辑器共用同一登录会话，
    因此这里只承载登录用户，不再是「用户 / 已配对中控设备」二选一。
    """

    user: User

    @property
    def is_session(self) -> bool:
        """恒为 True：所有查看者都是登录会话（保留此属性以表达「可读写视角」）。"""
        return True

    @property
    def is_admin_session(self) -> bool:
        """管理员会话：与 ``owner_only_user`` 同一口径（角色缺省按 ``ADMIN``）。"""
        role = str(getattr(self.user, "role", "") or "ADMIN").strip().upper()
        return role == "ADMIN" and bool(getattr(self.user, "is_active", True))


def authenticated_viewer(
    request: Request,
    response: Response,
    database: DatabaseSession,
    *,
    refresh: bool = True,
) -> ViewerPrincipal:
    user = resolve_session_user(request, response, database, refresh=refresh)
    if user is None:
        if request.cookies.get(_settings_cookie_name(request)):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={"code": "ADMIN_SESSION_INVALID", "message": "管理员登录状态已失效，请重新登录。"},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "VIEWER_AUTH_REQUIRED", "message": "请先登录。"},
        )
    return ViewerPrincipal(user=user)


def _settings_cookie_name(request: Request) -> str:
    settings = getattr(getattr(request.app, "state", None), "settings", None)
    return str(getattr(settings, "cookie_name", "") or "homeos_session")


def revalidate_viewer(request: Request) -> ViewerPrincipal:
    """长连接的会话复检：**只校验原始 Cookie，不续期**。

    媒体代理 / 摄像头流是持续响应，浏览器不会再收到 ``Set-Cookie``；如果这里照常续期，
    一条一直开着的流就能无限延长会话，吊销账号要等到流断开才生效。因此用临时
    ``Response`` 承接（续期写进去也回不到浏览器），并显式 ``refresh=False``。

    同步实现：调用点在 worker 线程（``asyncio.to_thread``）里，SQLite 查询不占事件循环。
    """
    with request.app.state.database.session_factory() as database:
        viewer = authenticated_viewer(request, Response(), database, refresh=False)
        database.expunge(viewer.user)
        return viewer


def require_viewer_entity(database: DatabaseSession | None, viewer: ViewerPrincipal, entity_id: str) -> None:
    """实体级 ACL：与命令代理 / 事件查询共用同一份 ``restrictions`` 判据。

    白名单为空（当前默认）时放行；一旦用户配了实体白名单，这里必须拦住 ——
    否则摄像头 / 媒体代理 / 3D 控制都会绕过「实体归属」这一层。

    ``database`` 参数保留：调用点在 worker 线程里已持有会话，将来若需要按库内状态
    二次确认（例如实体已删除）不必改签名。当前它**不被读取**（见下方 ``del``），
    所以调用方传 ``None`` 也是合法用法 —— 类型上必须允许，否则这个契约说不出口。
    """
    del database
    restrictions = resolve_restrictions(getattr(viewer.user, "preferences", None))
    if restrictions and not is_entity_allowed(entity_id, restrictions):
        forbidden(api_error("ACCESS_ENTITY_DENIED"))
