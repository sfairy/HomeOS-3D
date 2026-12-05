#!/usr/bin/env python3
"""材质主题库：槽位白名单、颜色/贴图互斥、数值夹取、CAS 冲突与引用扫描。

回归背景：0.9.2 的主题是**独立持久化**的稀疏覆盖（`mtheme:<32hex>`），
与仪表盘草稿分开存。这里钉住「写坏了不会报错、只会静默不生效」的几条：

1. 未知槽位必须拒绝（静默丢弃会让工作台改了不生效）；
2. 颜色与贴图同给必须拒绝；
3. 数值越界**夹取**而不是报错（滑块浮点误差不该让保存失败）；
4. 修订号 CAS：旧 revision 写入必须抛冲突，且 revision 自增；
5. `texture_ids` 覆盖所有贴图槽（删除材质的引用拦截靠它）。
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.api.material_themes import _theme_id
from homeos.backend.src.api.material_themes import router as theme_router
from homeos.backend.src.domains.studio3d.material_themes import (
    MATERIAL_THEME_SLOTS,
    MaterialThemeConflict,
    MaterialThemeStore,
    normalize_theme,
    texture_ids,
)
from homeos.backend.src.domains.studio3d.materials import MaterialStore
from homeos.backend.src.platform.core.http.errors import BusinessException


def _stores(tmp: Path) -> tuple[MaterialStore, MaterialThemeStore]:
    library = tmp / 'public' / 'static' / '3d-studio' / 'materials' / 'library'
    library.mkdir(parents=True)
    (library / 'catalog.json').write_text(
        json.dumps(
            {'schemaVersion': 1, 'materials': [{'id': 'builtin-mat:oak', 'name': '橡木', 'category': 'wood', 'file': 'textures/oak.webp', 'sha256': 'a' * 64}]},
            ensure_ascii=False,
        ),
        encoding='utf-8',
    )
    materials = MaterialStore(tmp / 'materials', tmp / 'public')
    materials.ensure_dirs()
    themes = MaterialThemeStore(tmp / 'material-themes', materials)
    themes.ensure_dirs()
    return materials, themes


def _rejects(materials: MaterialStore, payload: dict) -> bool:
    try:
        normalize_theme(payload, materials=materials)
    except BusinessException:
        return True
    return False


def test_slot_whitelist() -> None:
    with tempfile.TemporaryDirectory() as raw:
        materials, _ = _stores(Path(raw))
        base = {'name': 'A', 'baseStyle': 'default'}
        check('20 个槽位', len(MATERIAL_THEME_SLOTS) == 20, str(len(MATERIAL_THEME_SLOTS)))
        check('合法槽位通过', not _rejects(materials, {**base, 'slots': {'wall': {'color': '#112233'}}}))
        check('未知槽位拒绝', _rejects(materials, {**base, 'slots': {'ceiling': {'color': '#112233'}}}))
        check('颜色与贴图互斥', _rejects(materials, {**base, 'slots': {'wall': {'color': '#112233', 'textureId': 'builtin-mat:oak'}}}))
        check('不存在的贴图拒绝', _rejects(materials, {**base, 'slots': {'wall': {'textureId': 'builtin-mat:nope'}}}))
        check('非法颜色拒绝', _rejects(materials, {**base, 'slots': {'wall': {'color': 'red'}}}))
        # 槽位能力：前端 `resolveSlot` 会静默忽略不支持的能力，入口必须拒绝（否则「保存成功、画面没变」）。
        check(
            '不支持贴图的槽拒绝贴图',
            _rejects(materials, {**base, 'slots': {'wallTop': {'textureId': 'builtin-mat:oak'}}}),
        )
        check(
            '不支持旋转的槽拒绝旋转',
            _rejects(materials, {**base, 'slots': {'wall': {'rotation': 90}}}),
        )
        check(
            '不支持镜像的槽拒绝镜像',
            _rejects(materials, {**base, 'slots': {'rug': {'textureId': 'builtin-mat:oak', 'mirror': True}}}),
        )
        check(
            '支持镜像的槽通过',
            not _rejects(
                materials,
                {**base, 'slots': {'floorWood': {'textureId': 'builtin-mat:oak', 'mirror': True, 'rotation': 270}}},
            ),
        )


def test_clamp_and_revision() -> None:
    with tempfile.TemporaryDirectory() as raw:
        _materials, themes = _stores(Path(raw))
        theme = themes.create(
            {
                'name': '暮色',
                'baseStyle': 'warm-wood',
                'slots': {'floorWood': {'textureId': 'builtin-mat:oak', 'rotation': 900, 'tone': -999}},
            }
        )
        check('创建 revision=1', theme.revision == 1)
        check('旋转被夹到 360（270° 不再变 180°）', theme.slots['floorWood']['rotation'] == 360.0, repr(theme.slots))
        check('明暗被夹到 -20', theme.slots['floorWood']['tone'] == -20.0, repr(theme.slots))
        updated = themes.update(theme.theme_id, {**theme.as_document(), 'name': '改名'})
        check('更新后 revision=2', updated.revision == 2)
        try:
            themes.update(theme.theme_id, {**theme.as_document(), 'name': '旧版'})
        except MaterialThemeConflict as error:
            check('旧 revision 冲突', error.current == 2)
        else:
            check('旧 revision 冲突', False, '没有抛冲突')
        check('revision_for 含 id 与版本', themes.revision_for({theme.theme_id}) == f'{theme.theme_id}:2')


def test_texture_ids() -> None:
    summary = {'slots': {'wall': {'textureId': 'builtin-mat:oak'}, 'floorWood': {'color': '#ffffff'}}}
    check('texture_ids 只收贴图槽', texture_ids(summary) == {'builtin-mat:oak'}, repr(texture_ids(summary)))
    check('空主题没有贴图', texture_ids({}) == set())


def test_delete_and_recover() -> None:
    with tempfile.TemporaryDirectory() as raw:
        _materials, themes = _stores(Path(raw))
        theme = themes.create({'name': 'A', 'baseStyle': 'default', 'slots': {}})
        check('删除成功', themes.delete(theme.theme_id))
        check('删除后读不到', themes.get(theme.theme_id) is None)
        (themes.root / ('.theme-' + 'a' * 32 + '.tmp')).write_text('{}', encoding='utf-8')
        (themes.root / ('b' * 32 + '.json')).write_text('not json', encoding='utf-8')
        stats = themes.recover()
        check('恢复清理临时文件', stats['temporary'] == 1, repr(stats))
        check('恢复丢弃坏文件', stats['invalid'] == 1, repr(stats))


def test_path_id_normalization() -> None:
    """路径里的 id 必须能省略 `mtheme:` 前缀（上游 `_theme_id` 同口径）。

    回归背景：前端 `fetchMaterialTheme` / 工作台都用 `id.slice(7)` 请求裸 hex
    （`/api/v1/material-themes/1ff1…`），而上游 `_path` 用 `^mtheme:[a-f0-9]{32}$`
    匹配。漏掉归一化时**每次读取都 404**，前端又把 404 当「主题已删」静默降级 ——
    症状是「材质主题选了不生效」，控制台只有一行 404，很难定位。
    """
    with tempfile.TemporaryDirectory() as raw:
        _materials, themes = _stores(Path(raw))
        theme = themes.create({'name': 'A', 'baseStyle': 'default', 'slots': {}})
        bare_id = theme.theme_id.removeprefix('mtheme:')

        # 归一化本身：两种写法得到同一个完整 id，且已带前缀时**不重复叠加**。
        check('裸 hex 补前缀', _theme_id(bare_id) == theme.theme_id, _theme_id(bare_id))
        check('完整 id 原样', _theme_id(theme.theme_id) == theme.theme_id)

        # 真实失败路径：裸 hex 直接给 store 读不到（这就是 404 的成因）。
        check('裸 hex 直接读 store 读不到', themes.get(bare_id) is None)

        # 修复后的行为：归一化后能读到同一份主题。
        loaded = themes.get(_theme_id(bare_id))
        check('归一化后能读到', loaded is not None and loaded.theme_id == theme.theme_id)

        # 路由必须覆盖读/写/删三条，且都带 `{theme_id}` 路径参数。
        theme_routes = [
            (route.path, sorted(getattr(route, 'methods', None) or ()))
            for route in theme_router.routes
            if '{theme_id}' in getattr(route, 'path', '')
        ]
        methods = {method for _path, methods_for_route in theme_routes for method in methods_for_route}
        check('主题详情路由覆盖 GET/PUT/DELETE', {'GET', 'PUT', 'DELETE'} <= methods, repr(theme_routes))

        # 前端调用形状（`slice(7)`）必须与路由参数对得上：裸 hex 不含 `/` 与 `:`。
        check('裸 hex 可作单段路径', '/' not in bare_id and ':' not in bare_id)


def main() -> int:
    test_slot_whitelist()
    test_clamp_and_revision()
    test_texture_ids()
    test_delete_and_recover()
    test_path_id_normalization()
    report('材质主题库')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
