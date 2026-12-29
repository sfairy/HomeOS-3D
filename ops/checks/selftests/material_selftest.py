#!/usr/bin/env python3
"""material_library、material_theme_store 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：material_library, material_theme_store。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _material_library() -> None:
    """材质纹理库：id 规则、内置目录读取、上传归一化、删除与恢复清理。

    回归背景：独立的材质纹理库（``mat:<32hex>`` / ``builtin-mat:<slug>``）。
    这里钉住四条口径，它们错了不会编译报错、但会直接坏功能：

    1. **id 规则**：用户材质只认 32 位小写 hex，内置材质只认 slug；放宽会让路径穿越
       （``mat:../``）混进目录名；
    2. **内置目录**：读 ``catalog.json`` 的 72 项，缺产物时返回空表而不是抛错；
    3. **上传归一化**：正方形中心裁切 + WebP 落盘 + 元数据写入，目录里恰好三个文件；
    4. **恢复清理**：``.upload-*`` 临时目录、缺文件的目录都被移除。
    """


    import json
    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import ROOT, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.studio3d.materials import (
        BUILTIN_MATERIAL_ID,
        ITEM_FILES,
        MATERIAL_ID,
        MaterialStore,
        material_response,
        validate_restored_materials,
    )


    def _library(tmp: Path) -> Path:
        """造一个最小前端产物目录（只有 catalog.json）。"""
        library = tmp / 'public' / 'static' / 'models' / 'materials' / 'library'
        (library / 'textures').mkdir(parents=True)
        (library / 'catalog.json').write_text(
            json.dumps(
                {
                    'schemaVersion': 1,
                    'materials': [
                        {
                            'id': 'builtin-mat:pale-oak',
                            'name': '原木橡木',
                            'category': 'wood',
                            'file': 'textures/pale-oak.webp',
                            'sha256': 'a' * 64,
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            encoding='utf-8',
        )
        return tmp / 'public'


    def _texture(tmp: Path, color: tuple[int, int, int] = (180, 140, 100)) -> Path:
        from PIL import Image

        path = tmp / 'source.png'
        Image.new('RGB', (64, 32), color).save(path)
        return path


    def test_id_rules() -> None:
        check('用户材质 id 接受 32 位 hex', bool(MATERIAL_ID.match(f'mat:{"a" * 32}')))
        check('用户材质 id 拒绝大写', not MATERIAL_ID.match(f'mat:{"A" * 32}'))
        check('用户材质 id 拒绝路径穿越', not MATERIAL_ID.match('mat:../etc'))
        check('内置材质 id 接受 slug', bool(BUILTIN_MATERIAL_ID.match('builtin-mat:pale-oak')))
        check('内置材质 id 拒绝大写', not BUILTIN_MATERIAL_ID.match('builtin-mat:PaleOak'))


    def test_builtin_catalog() -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            frontend = _library(tmp)
            store = MaterialStore(tmp / 'materials', frontend)
            builtin = store.builtin_materials()
            check('内置目录读到 1 项', len(builtin) == 1, repr(builtin))
            check('内置项 id 正确', bool(builtin) and builtin[0].material_id == 'builtin-mat:pale-oak')
            payload = material_response(builtin[0])
            check('内置 URL 带 sha 版本', str(payload['url']).endswith('?v=' + 'a' * 16), str(payload['url']))
            # 缺产物时返回空表，不抛错。
            missing = MaterialStore(tmp / 'materials', tmp / 'nope')
            check('缺产物返回空表', missing.builtin_materials() == [])


    def test_upload_roundtrip() -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            store = MaterialStore(tmp / 'materials', _library(tmp))
            store.ensure_dirs()
            hex_id = 'b' * 32
            record = store.store(hex_id, '测试木纹', 'wood', 'floor', _texture(tmp))
            directory = store.item_dir(hex_id)
            present = {entry.name for entry in directory.iterdir() if entry.is_file()}
            check('目录里恰好三个文件', present == set(ITEM_FILES), repr(present))
            check('上传后出现在列表', [item.material_id for item in store.list_uploaded()] == [record.material_id])
            check('记录带 sha256', len(record.sha256) == 64)
            check('地面档用 1024', record.target == 'floor')
            check('删除成功', store.remove(record.material_id))
            check('删除后不在列表', store.list_uploaded() == [])


    def test_recover_cleanup() -> None:
        with tempfile.TemporaryDirectory() as raw:
            tmp = Path(raw)
            store = MaterialStore(tmp / 'materials', _library(tmp))
            store.ensure_dirs()
            (store.root / '.upload-deadbeef').mkdir()
            (store.root / ('c' * 32)).mkdir()
            removed = validate_restored_materials(store.root)
            check('恢复清理移除临时与残缺目录', len(removed) == 2, repr(removed))
            check('清理后目录为空', not any(store.root.iterdir()))


    def test_real_catalog_integrity() -> None:
        """逐项校验产物里的内置材质目录（不是只验一条样例）。

        回归背景：纹理重新生成后 `catalog.json` 的 sha256 与磁盘字节必须一起变。
        只验一条样例时，其它 71 张「文件缺失 / sha 不匹配」会一直到用户看到
        「材质贴不上」才暴露。这里对每一项都做文件存在 + sha256 匹配。
        """
        import hashlib

        library = ROOT / 'homeos/frontend/public/static/models/materials/library'
        catalog_path = library / 'catalog.json'
        check('产物目录存在', catalog_path.is_file(), str(catalog_path))
        payload = json.loads(catalog_path.read_text(encoding='utf-8'))
        materials = payload.get('materials') or []
        check('内置材质 72 项', len(materials) == 72, str(len(materials)))
        broken: list[str] = []
        for item in materials:
            for key in ('file', 'thumbnail'):
                relative = item.get(key)
                target = library / str(relative or '')
                if not relative or not target.is_file():
                    broken.append(f"{item.get('id')}:{key}")
                    continue
                expected = item.get('sha256' if key == 'file' else 'thumbnailSha256')
                if not expected:
                    continue
                digest = hashlib.sha256(target.read_bytes()).hexdigest()
                if digest != expected:
                    broken.append(f"{item.get('id')}:{key}:sha")
        check('每项纹理 / 缩略图都存在且 sha256 匹配', not broken, ', '.join(broken[:8]))


    def main() -> int:
        test_id_rules()
        test_builtin_catalog()
        test_upload_roundtrip()
        test_recover_cleanup()
        test_real_catalog_integrity()
        report('材质纹理库')
        return 0
    main()


def _material_theme_store() -> None:
    """材质主题库：槽位白名单、颜色/贴图互斥、数值夹取、CAS 冲突与引用扫描。

    回归背景：主题是**独立持久化**的稀疏覆盖（`mtheme:<32hex>`），
    与仪表盘草稿分开存。这里钉住「写坏了不会报错、只会静默不生效」的几条：

    1. 未知槽位与不支持的字段必须拒绝（静默丢弃会让工作台改了不生效）；
    2. 颜色与贴图可共存（颜色作为贴图染色）；
    3. 数值/枚举/布尔严格校验，越界或类型错误直接拒绝，不做夹取；
    4. 修订号 CAS：旧 revision 写入必须抛冲突，且 revision 自增；
    5. `texture_ids` 覆盖所有贴图槽（删除材质的引用拦截靠它）。
    """


    import json
    import tempfile
    from pathlib import Path

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.studio.routers.material_themes import _theme_id
    from homeos.backend.api.modules.studio.routers.material_themes import router as theme_router
    from homeos.backend.api.modules.studio.studio3d.material_themes import (
        MATERIAL_THEME_SLOTS,
        MaterialThemeConflict,
        MaterialThemeStore,
        normalize_theme,
    )
    from homeos.backend.api.modules.studio.studio3d.materials import MaterialStore
    from homeos.backend.api.platform.contracts.material_contract import texture_ids
    from homeos.backend.api.platform.http.errors import BusinessException


    def _stores(tmp: Path) -> tuple[MaterialStore, MaterialThemeStore]:
        library = tmp / 'public' / 'static' / 'models' / 'materials' / 'library'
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
            check('21 个槽位', len(MATERIAL_THEME_SLOTS) == 21, str(len(MATERIAL_THEME_SLOTS)))
            check('合法槽位通过', not _rejects(materials, {**base, 'slots': {'wall': {'color': '#112233'}}}))
            check(
                '建筑玻璃槽支持颜色',
                not _rejects(materials, {**base, 'slots': {'buildingGlass': {'color': '#a9c5d3'}}}),
            )
            check('未知槽位拒绝', _rejects(materials, {**base, 'slots': {'ceiling': {'color': '#112233'}}}))
            check('颜色与贴图可共存', not _rejects(materials, {**base, 'slots': {'wall': {'color': '#112233', 'textureId': 'builtin-mat:oak'}}}))
            check('不支持的字段拒绝', _rejects(materials, {**base, 'slots': {'wall': {'tone': 3}}}))
            check('不存在的贴图拒绝', _rejects(materials, {**base, 'slots': {'wall': {'textureId': 'builtin-mat:nope'}}}))
            check('非法颜色拒绝', _rejects(materials, {**base, 'slots': {'wall': {'color': 'red'}}}))
            check('缺失基底拒绝', _rejects(materials, {'name': 'A', 'slots': {}}))
            check('非法基底拒绝', _rejects(materials, {**base, 'baseStyle': 'nope', 'slots': {}}))
            check('名称超长拒绝', _rejects(materials, {**base, 'name': 'a' * 41, 'slots': {}}))
            check('名称控制字符拒绝', _rejects(materials, {**base, 'name': 'a\x01b', 'slots': {}}))
            check('数值越界拒绝', _rejects(materials, {**base, 'slots': {'floorWood': {'tone': -999}}}))
            check('布尔数值拒绝', _rejects(materials, {**base, 'slots': {'floorWood': {'roughness': True}}}))
            check('非法旋转拒绝', _rejects(materials, {**base, 'slots': {'floorWood': {'rotation': 45}}}))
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
                '墙槽接受弧墙旋转与镜像',
                not _rejects(
                    materials,
                    {**base, 'slots': {'wall': {'textureId': 'builtin-mat:oak', 'arcRotation': 90, 'arcMirror': True}}},
                ),
            )
            check(
                'rug 支持镜像',
                not _rejects(
                    materials,
                    {**base, 'slots': {'rug': {'textureId': 'builtin-mat:oak', 'mirror': True, 'rotation': 270}}},
                ),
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
                    'slots': {'floorWood': {'textureId': 'builtin-mat:oak', 'rotation': 270, 'tone': -20}},
                }
            )
            check('创建 revision=1', theme.revision == 1)
            check('旋转枚举保留', theme.slots['floorWood']['rotation'] == 270, repr(theme.slots))
            check('明暗边界保留', theme.slots['floorWood']['tone'] == -20, repr(theme.slots))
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
                (getattr(route, 'path', ''), sorted(getattr(route, 'methods', None) or ()))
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
    main()


def main() -> int:
    _material_library()
    _material_theme_store()
    report("材质")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
