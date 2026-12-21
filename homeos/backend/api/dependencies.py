from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import Depends, HTTPException, Request, Response, status

from .modules.dashboard.panel.asset_refs import document_asset_ids, theme_texture_ids
from .modules.studio.studio3d.projects.schema import ProjectDraft
from .platform.database.models import User
from .platform.security.auth_context import get_current_user
from .platform.security.viewer_scope import (
    DatabaseSession,
    ViewerPrincipal,
    authenticated_viewer,
    resolve_session_user,
)


def authenticated_user(
    request: Request, response: Response, database: DatabaseSession, *, read_only: bool = False
) -> User:
    user = resolve_session_user(request, response, database, refresh=not read_only, read_only=read_only)
    if user is None:
        cookie_name = str(getattr(request.app.state.settings, "cookie_name", "") or "homeos_session")
        if request.cookies.get(cookie_name):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={"code": "ADMIN_SESSION_INVALID", "message": "管理员登录状态已失效，请重新登录。"},
            )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "VIEWER_AUTH_REQUIRED", "message": "请先登录。"},
        )
    return user


def _short_lived_admin(request: Request, response: Response, *, read_only: bool = False) -> User:
    with request.app.state.database.session_factory() as database:
        user = authenticated_user(request, response, database, read_only=read_only)
        if user in database:
            database.expunge(user)
        return user


def authenticated_short_lived_user(request: Request, response: Response) -> User:
    """用独立短会话取一份脱离会话的用户快照。

    路由用 ``CurrentUser``（复用请求级会话，不为每个请求多开一条连接）；本函数只给
    需要在会话之外持有用户对象的调用点用 —— ``modules/backup/routers/backups.py`` 在后台线程里跑导出任务。
    """
    return _short_lived_admin(request, response, read_only=False)


def read_only_admin(request: Request, response: Response) -> User:
    """Do not renew or prune sessions while reading diagnostics."""
    return _short_lived_admin(request, response, read_only=True)


CurrentUser = Annotated[User, Depends(authenticated_user)]
ReadOnlyAdmin = Annotated[User, Depends(read_only_admin)]


#: 账号角色常量：与参考实现一致（``ADMIN`` / ``MEMBER``）。
ROLE_ADMIN = "ADMIN"
ROLE_MEMBER = "MEMBER"


def owner_only_user(user: CurrentUser) -> User:
    role = str(getattr(user, "role", "") or ROLE_ADMIN).strip().upper()
    if not bool(getattr(user, "is_active", True)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "ACCOUNT_DISABLED", "message": "账号已停用，请联系管理员。"},
        )
    if role != ROLE_ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "OWNER_ONLY", "message": "仅管理员可访问"},
        )
    return user


OwnerOnlyUser = Annotated[User, Depends(owner_only_user)]


def _license_restricted(request: Request) -> HTTPException:
    """授权门禁统一的 403：``detail.code = LICENSE_RESTRICTED``。

    ``detail`` 是既有协议的一部分（studio 侧 ``home.ts`` / ``display.ts`` /
    ``studio-app.ts`` 读 ``payload.detail.code`` 判断「该跳到激活页」），所以这里保持
    结构不变，只把「什么时候需要 403」的判断收成一处，避免两个门禁依赖各写一份文案与形状。
    """
    license_status = request.app.state.license_service.status()
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={
            "code": "LICENSE_RESTRICTED",
            "message": "当前授权状态不允许执行此操作。",
            "licenseStatus": license_status["status"],
        },
    )


def licensed_user(request: Request, user: CurrentUser) -> User:
    if not request.app.state.license_service.allows():
        raise _license_restricted(request)
    return user


LicensedUser = Annotated[User, Depends(licensed_user)]


def licensed_cached_session(request: Request, user: Annotated[dict, Depends(get_current_user)]) -> dict:
    """登录 + 授权门禁的轻量版：会话解析走 ``get_current_user`` 的短 TTL 缓存。

    只给「静态代码资源」这类高并发、不需要 ORM 用户实体的只读路由用：一个 3D 舞台
    冷启动会并发拉上百个运行时模块，逐个开库查 sessions 表会把连接池排满。
    吊销语义与 ``get_current_user`` 相同（登出/改密立即清缓存，其余最多滞后 TTL）。
    """
    if not request.app.state.license_service.allows():
        raise _license_restricted(request)
    return user


LicensedCachedSession = Annotated[dict, Depends(licensed_cached_session)]


def require_license_feature(request: Request, feature: str) -> None:
    """路由级功能码门禁：登录之上再判一次「这张租约有没有开通这个能力」。

    ``LicensedUser`` / ``LicensedViewer`` 只判「授权整体是否可用」，不判具体能力，
    因此素材、展示数据这类路由必须显式调用本依赖，否则只买基础版的租约也能读到。
    判定与 ``LicenseService.allows`` 共用同一份 ``features.granted``（含 ``all`` 展开与蕴含）。

    ``feature`` 一律传 ``domains.license.features`` 里的常量，不要写字面串。
    """
    if not request.app.state.license_service.allows(feature):
        raise _license_restricted(request)


def license_feature(feature: str):
    """把 :func:`require_license_feature` 包成路由级依赖。

    供 ``APIRouter(dependencies=[license_feature(FEATURE_X)])`` 使用 —— 整个模块路由共享
    一个能力码门禁，新增端点默认受保护，不必逐个补 ``require_license_feature``。
    """

    def _dependency(request: Request) -> None:
        require_license_feature(request, feature)

    return Depends(_dependency)


def authenticated_short_lived_viewer(request: Request, response: Response) -> ViewerPrincipal:
    "返回已脱离会话的身份数据，以释放身份验证持有的数据库连接。"
    with request.app.state.database.session_factory() as database:
        viewer = authenticated_viewer(request, response, database)
        if viewer.user in database:
            database.expunge(viewer.user)
        return viewer


CurrentViewer = Annotated[ViewerPrincipal, Depends(authenticated_short_lived_viewer)]


def licensed_viewer(request: Request, viewer: CurrentViewer) -> ViewerPrincipal:
    if not request.app.state.license_service.allows():
        raise _license_restricted(request)
    return viewer


LicensedViewer = Annotated[ViewerPrincipal, Depends(licensed_viewer)]
ShortLivedCurrentViewer = Annotated[ViewerPrincipal, Depends(authenticated_short_lived_viewer)]


def licensed_short_lived_viewer(request: Request, viewer: ShortLivedCurrentViewer) -> ViewerPrincipal:
    return licensed_viewer(request, viewer)


ShortLivedLicensedViewer = Annotated[ViewerPrincipal, Depends(licensed_short_lived_viewer)]


def require_viewer_project(viewer: ViewerPrincipal, project_id: str) -> None:
    """校验查看者是否能访问指定仪表盘。

    当前模型是单账号：所有登录会话都是管理员，可访问全部仪表盘 —— 因此这里不做
    「项目归属」收敛（也就没有可比的 owner 维度）。但**必须拒绝空 project_id**：
    下游的控制分支用「有没有 projectId」决定是否做绑定校验（``api.py`` 的
    ``_control_environment_device`` 等），空串会让绑定校验整段被跳过，
    于是任意灯/开关都能借 3D 控制入口下发。

    将来若给 ``ProjectDraft`` 增加 owner，在这里按 owner 判定即可，调用点不用改。
    """
    del viewer
    if not str(project_id or "").strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "PROJECT_ID_REQUIRED",
                "message": "缺少仪表盘标识，无法校验控件绑定。",
            },
        )


def viewer_entity_ids(database: DatabaseSession, viewer: ViewerPrincipal) -> set[str] | None:
    """SQL 侧的实体白名单；``None`` 表示不加 ``IN`` 过滤。

    这里**刻意**不直接用 ``restrictions``：那是**前缀**列表（``light.`` / ``switch.foo``），
    而调用方拿它拼 ``HAEntity.entity_id.in_(...)``，前缀会被当精确值匹配，结果一条都不命中。
    逐实体的前缀判定由 :func:`require_viewer_entity` 负责（它走 ``is_entity_allowed``），
    两条路径分工不同，不能互相替代。
    """
    del database, viewer
    return None


def viewer_user_asset_ids(
    database: DatabaseSession,
    viewer: ViewerPrincipal,
    prefixes: tuple[str, ...] = ("user:",),
) -> set[str] | None:
    """返回当前查看者可见的用户素材白名单；``None`` 表示不限制。

    素材与实体是**两个**隔离维度：实体白名单（``restrictions``）描述的是 ``domain.object_id``，
    拿来比 ``user:<hex>`` 会全量误判。当前没有「按素材归属收敛」的需求，故不限制；
    这一点是显式决策，不是未实现的占位。
    """
    del database, viewer, prefixes
    return None


def viewer_asset_ids(
    database: DatabaseSession,
    viewer: ViewerPrincipal,
    prefixes: tuple[str, ...] = ("user:", "studio3d:", "font:"),
    material_themes: Any = None,
) -> set[str] | None:
    """查看者可见的可变素材白名单；``None`` 表示不限制（对齐上游）。

    上游语义有两条分支，本仓库照原样保留：

    1. **没有仪表盘作用域**（``viewer.project_id is None``）→ 返回 ``None``（不限制）。
       本仓库的查看者恒为登录会话（配对机制已移除，见 ``ViewerPrincipal`` 说明），
       因此**当前所有调用都走这一支** —— 与上游「编辑器会话」完全一致。
    2. **有仪表盘作用域**（展示设备）→ 该仪表盘文档里引用的素材 + 主题纹理，
       即「只认自己这份仪表盘用到的素材」。
    3. 传了 ``material_themes``（主题库快照）时，把 ``mtheme:`` 引用展开成纹理 id 一并放行，
       否则换了主题的展示端会因为纹理不在白名单里而被 403。
    """
    if viewer_project_id(viewer) is None:
        return None
    allowed = set(_viewer_document_projection(database, viewer, 'assets', _document_asset_projection))
    if material_themes is not None:
        theme_ids = {item for item in allowed if item.startswith('mtheme:')}
        allowed.update(theme_texture_ids(material_themes, theme_ids))
    return allowed


#: 素材投影允许的前缀：用户素材 / 3D 素材 / 字体 / 材质主题。
_ASSET_PROJECTION_PREFIXES = ('user:', 'studio3d:', 'font:', 'mtheme:')


def viewer_project_id(viewer: ViewerPrincipal) -> str | None:
    """查看者绑定的仪表盘 id；登录会话（无展示设备）返回 ``None``。

    上游同名属性是 ``viewer.project_id``（来自 ``DisplayDevice``）。本仓库没有展示设备，
    单独抽一个函数是为了让 :func:`viewer_asset_ids` 与 :func:`_viewer_document_projection`
    保持上游的调用形状，同时不必给 ``ViewerPrincipal`` 塞一个恒为 ``None`` 的字段。
    """
    display = getattr(viewer, 'display', None)
    project_id = getattr(display, 'project_id', None)
    return project_id if isinstance(project_id, str) and project_id else None


def _document_asset_projection(document: Any) -> frozenset[str]:
    """文档 → 素材 id 集合（只保留投影前缀，``frozenset`` 便于缓存）。"""
    return frozenset(item for item in document_asset_ids(document) if item.startswith(_ASSET_PROJECTION_PREFIXES))


def _viewer_document_projection(
    database: DatabaseSession,
    viewer: ViewerPrincipal,
    kind: str,
    projector: Any,
) -> set[str]:
    """把「查看者可见的仪表盘文档」投影成素材集合（上游同名函数）。

    只投影 :func:`viewer_project_id` 指向的那一份文档；没有作用域时返回空集
    （调用方已在 :func:`viewer_asset_ids` 里先行返回 ``None``）。
    """
    del kind  # 目前只有 'assets' 一种投影；保留参数以对齐上游签名。
    project_id = viewer_project_id(viewer)
    if not project_id:
        return set()
    draft = database.get(ProjectDraft, project_id)
    if draft is None or not draft.document_json:
        return set()
    try:
        document = json.loads(draft.document_json)
    except (TypeError, ValueError):
        return set()
    return set(projector(document))


def require_viewer_asset(
    database: DatabaseSession,
    viewer: ViewerPrincipal,
    asset_id: str,
) -> None:
    """校验素材属于当前查看者的仪表盘；``None`` 白名单时恒放行。"""
    allowed = viewer_asset_ids(database, viewer)
    if allowed is None or asset_id in allowed:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail="该图片不属于当前中控仪表盘。",
    )


def require_viewer_user_asset(database: DatabaseSession, viewer: ViewerPrincipal, asset_id: str) -> None:
    """校验查看者是否有权访问该素材；登录会话不做收敛。"""
    return
