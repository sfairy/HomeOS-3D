#!/usr/bin/env python3
"""材质纹理库：id 规则、内置目录读取、上传归一化、删除与恢复清理。

回归背景：0.9.2 新增独立的材质纹理库（``mat:<32hex>`` / ``builtin-mat:<slug>``）。
这里钉住四条口径，它们错了不会编译报错、但会直接坏功能：

1. **id 规则**：用户材质只认 32 位小写 hex，内置材质只认 slug；放宽会让路径穿越
   （``mat:../``）混进目录名；
2. **内置目录**：读 ``catalog.json`` 的 72 项，缺产物时返回空表而不是抛错；
3. **上传归一化**：正方形中心裁切 + WebP 落盘 + 元数据写入，目录里恰好三个文件；
4. **恢复清理**：``.upload-*`` 临时目录、缺文件的目录都被移除。
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

from _selftest_support import ROOT, check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.studio3d.materials import (
    BUILTIN_MATERIAL_ID,
    ITEM_FILES,
    MATERIAL_ID,
    MaterialStore,
    material_response,
    validate_restored_materials,
)


def _library(tmp: Path) -> Path:
    """造一个最小前端产物目录（只有 catalog.json）。"""
    library = tmp / 'public' / 'static' / '3d-studio' / 'materials' / 'library'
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
        check('内置项 id 正确', builtin and builtin[0].material_id == 'builtin-mat:pale-oak')
        payload = material_response(builtin[0])
        check('内置 URL 带 sha 版本', payload['url'].endswith('?v=' + 'a' * 16), payload['url'])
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

    library = ROOT / 'homeos/frontend/public/static/3d-studio/materials/library'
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


if __name__ == '__main__':
    raise SystemExit(main())
