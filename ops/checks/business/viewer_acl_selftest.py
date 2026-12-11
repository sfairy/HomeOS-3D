#!/usr/bin/env python3
"""查看者 ACL：实体白名单解析、实体级拒绝、空 projectId 拒绝。

回归背景：``require_viewer_entity`` / ``require_viewer_project`` / ``resolve_restrictions``
此前都是**恒放行**的占位实现（``return`` / ``return None``）。注释写着「实体归属校验」，
实际任何登录会话都能读任意摄像头实体、用空 projectId 让 3D 控制的绑定校验整段被跳过。

这里钉住三件事：

- ``resolve_restrictions`` 能从用户偏好解析出前缀白名单（两种写法）；
- ``require_viewer_entity`` 在配了白名单后确实拒绝不在名单里的实体；
- ``require_viewer_project`` 拒绝空 projectId（否则下游跳过绑定校验）。
"""

from __future__ import annotations

from types import SimpleNamespace

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from fastapi import HTTPException

from homeos.backend.src.dependencies import require_viewer_project
from homeos.backend.src.platform.core.http.errors import BusinessException
from homeos.backend.src.platform.security.auth_context import resolve_restrictions
from homeos.backend.src.platform.security.viewer_scope import ViewerPrincipal, require_viewer_entity


def _viewer(preferences) -> ViewerPrincipal:
    return ViewerPrincipal(user=SimpleNamespace(preferences=preferences))


def _rejects(call) -> bool:
    try:
        call()
    except (HTTPException, BusinessException):
        return True
    return False


def test_resolve_restrictions_shapes() -> None:
    check('缺省为 None', resolve_restrictions(None) is None)
    check('空对象为 None', resolve_restrictions({}) is None)
    check(
        '直接键解析',
        resolve_restrictions({'entityRestrictions': ['light.', 'switch.foo']}) == ['light.', 'switch.foo'],
    )
    check(
        '嵌套 access 解析',
        resolve_restrictions({'access': {'restrictions': ['cover.']}}) == ['cover.'],
    )
    check('空数组归一为 None', resolve_restrictions({'entityRestrictions': []}) is None)
    check('非数组归一为 None', resolve_restrictions({'entityRestrictions': 'light.'}) is None)
    check('空白项被丢弃', resolve_restrictions({'entityRestrictions': ['', '  ', 'light.']}) == ['light.'])


def test_require_viewer_entity() -> None:
    # 无白名单：放行
    require_viewer_entity(None, _viewer(None), 'camera.front')
    check('无白名单放行', True)

    # 有白名单：命中放行，未命中拒绝
    viewer = _viewer({'entityRestrictions': ['light.', 'switch.den']})
    require_viewer_entity(None, viewer, 'light.kitchen')
    check('前缀命中放行', True)
    check('未命中拒绝', _rejects(lambda: require_viewer_entity(None, viewer, 'camera.front')))

    # 精确实体
    exact = _viewer({'entityRestrictions': ['switch.den']})
    require_viewer_entity(None, exact, 'switch.den')
    check('精确命中放行', True)
    check('同域其它实体拒绝', _rejects(lambda: require_viewer_entity(None, exact, 'switch.ke_ting')))


def test_require_viewer_project() -> None:
    viewer = _viewer(None)
    require_viewer_project(viewer, 'project-1')
    check('非空 projectId 放行', True)
    check('空 projectId 拒绝', _rejects(lambda: require_viewer_project(viewer, '')))
    check('空白 projectId 拒绝', _rejects(lambda: require_viewer_project(viewer, '   ')))


def main() -> int:
    test_resolve_restrictions_shapes()
    test_require_viewer_entity()
    test_require_viewer_project()
    report('查看者 ACL')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
