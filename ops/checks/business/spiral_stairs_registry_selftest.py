#!/usr/bin/env python3
"""旋转楼梯：资产、注册表、材质槽与生成表必须四处一致。

回归背景：0.9.1 新增 `spiral-stairs`（三种主题材质）。这类「新模型」最容易漏的不是模型文件，
而是散落在四处的注册点：

1. 资产目录里要有 `<中文名>.glb` / `<中文名>-lite.glb`；
2. `model-asset-folders.ts` 的 id 表要有它（否则生成器扫不到）；
3. `item-catalog.ts` 要有尺寸/名称/图标，且 `stairItemTypeSet` 要包含它（否则落位当作普通家具）；
4. `studio-model-material-roles.ts` 的三个材质槽名必须**逐字等于** GLB 里的 `materials[].name`
   （槽名错一个字符，整件模型就是默认灰）。

任何一处漏了，表现都是「卡片能拖、落地是灰盒子」或「没有接触阴影」，很难从界面上看出根因。
"""

from __future__ import annotations

import json
import re
import struct
from pathlib import Path

from _selftest_support import ROOT, check, report

FRONTEND = ROOT / "homeos" / "frontend"
MODEL_DIR = FRONTEND / "public" / "static" / "3d-studio" / "models" / "家居" / "建筑与交通"
CATALOG = FRONTEND / "src" / "studio" / "authoring" / "items" / "item-catalog.ts"
FOLDERS = FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "model-asset-folders.ts"
ROLES = FRONTEND / "src" / "studio" / "authoring" / "materials" / "studio-model-material-roles.ts"
GENERATED = (
    FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "model-file-names.generated.ts"
)
DESCRIPTORS = (
    FRONTEND / "src" / "studio" / "authoring" / "loaders" / "external-models" / "external-models-shared.ts"
)

ITEM_TYPE = "spiral-stairs"
DISPLAY_NAME = "旋转楼梯"


def _read(path: Path) -> str:
    check(f"存在 {path.name}", path.is_file(), str(path))
    return path.read_text(encoding="utf-8")


def glb_material_names(path: Path) -> list[str]:
    """读 GLB 的 JSON 块，取出 `materials[].name`（浏览器端按名字匹配材质槽）。"""
    data = path.read_bytes()
    magic, version, _length = struct.unpack_from("<III", data, 0)
    check(f"{path.name} 是 GLB", magic == 0x46546C67 and version == 2, f"magic={magic:#x} version={version}")
    chunk_length, chunk_type = struct.unpack_from("<II", data, 12)
    check(f"{path.name} 首块是 JSON", chunk_type == 0x4E4F534A, hex(chunk_type))
    payload = json.loads(data[20 : 20 + chunk_length].decode("utf-8"))
    return [str(material.get("name") or "") for material in payload.get("materials", [])]


def test_assets() -> None:
    for suffix in ("", "-lite"):
        path = MODEL_DIR / f"{DISPLAY_NAME}{suffix}.glb"
        check(f"资产存在 {path.name}", path.is_file(), str(path))
    full_materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}.glb")
    lite_materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}-lite.glb")
    check("完整模型有三个材质", len(full_materials) == 3, repr(full_materials))
    check("lite 与完整模型材质一致", sorted(full_materials) == sorted(lite_materials), repr(lite_materials))
    check(
        "材质名带 spiral-stairs 前缀",
        all(name.startswith("spiral-stairs") for name in full_materials),
        repr(full_materials),
    )


def test_folder_registry() -> None:
    source = _read(FOLDERS)
    architecture = re.search(r"'home/architecture':\s*\[(.*?)\]", source, re.DOTALL)
    check("找到建筑与交通分组", architecture is not None)
    assert architecture is not None
    check(f"分组登记了 {ITEM_TYPE}", f"'{ITEM_TYPE}'" in architecture.group(1))


def test_item_catalog() -> None:
    source = _read(CATALOG)
    entry = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\}},", source, re.DOTALL)
    check(f"item-catalog 有 {ITEM_TYPE}", entry is not None)
    assert entry is not None
    block = entry.group(1)
    check("名称是旋转楼梯", f"name: '{DISPLAY_NAME}'" in block, block[:120])
    check("有图标", "glyph:" in block, block[:120])
    check("有高度", re.search(r"height:\s*3\.72", block) is not None, block[:160])
    stair_set = re.search(r"stairItemTypeSet = new Set\(\[(.*?)\]\)", source, re.DOTALL)
    check("找到 stairItemTypeSet", stair_set is not None)
    assert stair_set is not None
    check("阶梯集合包含它", f"'{ITEM_TYPE}'" in stair_set.group(1), stair_set.group(1))


def test_descriptor() -> None:
    source = _read(DESCRIPTORS)
    entry = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\n  \}},", source, re.DOTALL)
    check("外部模型描述符存在", entry is not None)
    assert entry is not None
    block = entry.group(1)
    check("lite 走 modelAssetUrl", "modelAssetUrl('spiral-stairs', 'lite')" in block, block[:200])
    check("full 走 fallbackUrl", "modelAssetUrl('spiral-stairs', 'full')" in block, block[:200])
    check("保留原点", "preserveOrigin: true" in block, block[:200])
    check("登记了 scaleBasis", re.search(r"scaleBasis:\s*\[2,\s*3\.72,\s*2\]", block) is not None, block[:200])


def test_material_roles() -> None:
    source = _read(ROLES)
    check("角色映射归 stair", re.search(rf"'{re.escape(ITEM_TYPE)}':\s*'stair'", source) is not None)
    slot_block = re.search(rf"'{re.escape(ITEM_TYPE)}':\s*\{{(.*?)\n  \}},", source, re.DOTALL)
    check("材质槽表存在", slot_block is not None)
    assert slot_block is not None
    declared = dict(re.findall(r"'([^']+)':\s*'([^']+)'", slot_block.group(1)))
    check("三个槽位齐全", set(declared.values()) == {"tread", "frame", "handrail"}, repr(declared))
    materials = glb_material_names(MODEL_DIR / f"{DISPLAY_NAME}.glb")
    check(
        "槽名与 GLB 材质名逐字一致",
        set(declared) == set(materials),
        f"槽={sorted(declared)} GLB={sorted(materials)}",
    )


def test_generated_table() -> None:
    source = _read(GENERATED)
    check("生成表登记了中文名", f"'{ITEM_TYPE}': '{DISPLAY_NAME}'" in source)


def main() -> int:
    test_assets()
    test_folder_registry()
    test_item_catalog()
    test_descriptor()
    test_material_roles()
    test_generated_table()
    report("旋转楼梯注册")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
