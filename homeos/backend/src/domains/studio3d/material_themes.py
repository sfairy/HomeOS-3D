"""材质主题库：稀疏的 3D 材质覆盖 + 独立于仪表盘草稿的修订号（上游 `material_themes.py`）。

## 数据形态

一个主题是「在某个内置基底风格上，覆盖若干材质槽位」的稀疏记录::

    {
      "schemaVersion": 1,
      "id": "mtheme:<32hex>",
      "revision": 7,
      "updatedAt": "2026-12-01T10:00:00+00:00",
      "name": "暮色胡桃",
      "baseStyle": "warm-wood",
      "slots": {
        "floorWood":   {"textureId": "builtin-mat:honey-oak", "scaleMeters": 1.2, "rotation": 90},
        "wall":        {"color": "#e8e2d9", "roughness": 0.8, "tone": 3},
        "appliance":   {"textureId": "mat:...", "metalness": 0.6}
      }
    }

- **槽位白名单**：只有 :data:`MATERIAL_THEME_SLOTS` 里的 20 个槽能写。未知槽直接拒绝，
  不静默丢弃 —— 静默丢弃会让「工作台里改了、保存后没生效」变成不可诊断问题。
- **颜色与贴图互斥**：一个槽要么走纯色（`color`），要么走贴图（`textureId`），
  同时给会拒绝。贴图 id 必须真实存在（内置或用户材质）。
- **数值夹取**：`scaleMeters`/`rotation`/`roughness`/`metalness`/`tone` 超出范围时
  **夹到边界**而不是报错 —— 它们来自滑块，越界只会是浮点误差。
- **修订号独立**：主题的 `revision` 与仪表盘草稿无关；项目侧通过
  `revision_for(theme_ids)` 汇总，主题一改，引用它的项目 revision 就变。

## 存储

`data/assets/material-themes/<hex>.json`，临时文件 `.theme-<hex>.tmp` 写完后 `os.replace`。
不建索引：条目数远小于材质数，`readdir` + 读 JSON 足够，且少一个会半更新的一致性点。
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import shutil
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .lighting import LIGHTING_THEMES
from .materials import BUILTIN_MATERIAL_ID, MATERIAL_ID, MaterialStore
from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.studio3d.material_themes")

#: 主题 id：``mtheme:<32 位小写 hex>``。
THEME_ID = re.compile(r"^mtheme:[0-9a-f]{32}$")

#: 20 个材质槽位（与前端 `MATERIAL_THEME_SLOTS` 逐名一致，改一处必须改两处）。
MATERIAL_THEME_SLOTS: frozenset[str] = frozenset(
    {
        "floorWood",
        "floorTile",
        "wall",
        "wallTop",
        "cabinetWood",
        "furnitureWood",
        "woodDark",
        "countertop",
        "sofaFabric",
        "bedding",
        "softAccent",
        "rug",
        "curtain",
        "interiorDoor",
        "entryDoor",
        "metalFrame",
        "appliance",
        "courtyardGrass",
        "courtyardStone",
        "courtyardWood",
    }
)

#: 槽位能力（与前端 `MATERIAL_THEME_SLOTS` 的 `texture` / `rotate` / `mirror` 逐项一致）。
#:
#: 为什么后端也要这份：前端 `resolveSlot` 对「槽位不支持的能力」是**静默忽略**的，
#: 用户在工作台里存了 `wallTop.textureId` 之后「保存成功、画面没变」，只剩一行 404 级别的
#: 疑惑。这里把不支持的能力直接判为非法，写入口就给出可读的错误。
SLOT_FLAGS: dict[str, dict[str, bool]] = {
    "floorWood": {"texture": True, "rotate": True, "mirror": True},
    "floorTile": {"texture": True, "rotate": True, "mirror": True},
    "wall": {"texture": True, "rotate": False, "mirror": False},
    "wallTop": {"texture": False, "rotate": False, "mirror": False},
    "cabinetWood": {"texture": True, "rotate": True, "mirror": True},
    "furnitureWood": {"texture": True, "rotate": True, "mirror": True},
    "woodDark": {"texture": True, "rotate": True, "mirror": True},
    "countertop": {"texture": True, "rotate": True, "mirror": True},
    "sofaFabric": {"texture": True, "rotate": False, "mirror": False},
    "bedding": {"texture": True, "rotate": False, "mirror": False},
    "softAccent": {"texture": True, "rotate": False, "mirror": False},
    "rug": {"texture": True, "rotate": True, "mirror": False},
    "curtain": {"texture": True, "rotate": False, "mirror": False},
    "interiorDoor": {"texture": False, "rotate": False, "mirror": False},
    "entryDoor": {"texture": False, "rotate": False, "mirror": False},
    "metalFrame": {"texture": False, "rotate": False, "mirror": False},
    "appliance": {"texture": False, "rotate": False, "mirror": False},
    "courtyardGrass": {"texture": True, "rotate": False, "mirror": False},
    "courtyardStone": {"texture": True, "rotate": True, "mirror": True},
    "courtyardWood": {"texture": True, "rotate": True, "mirror": True},
}

#: 主题名上限（工作台输入框 `maxLength` 同口径）。
THEME_NAME_LIMIT = 80

#: 数值范围（超出夹取，不报错）。
SLOT_BOUNDS = {
    "scaleMeters": (0.05, 8.0),
    # 与工作台 0/90/180/270 一致：夹到 ±180 会把 270° 变成 180°（看起来「旋转没生效」）。
    "rotation": (0.0, 360.0),
    "roughness": (-1.0, 1.0),
    "metalness": (-1.0, 1.0),
    "tone": (-20.0, 20.0),
}

#: 落盘文件名格式。
_THEME_FILE = re.compile(r"^[0-9a-f]{32}\.json$")
_TMP_FILE = re.compile(r"^\.theme-[0-9a-f]{32}\.tmp$")

_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def theme_error(reason: str) -> BusinessException:
    return BusinessException(ErrorCode.VALIDATION_FAILED, api_error("MATERIAL_THEME_INVALID", reason), 422)


def theme_not_found() -> BusinessException:
    return BusinessException(ErrorCode.NOT_FOUND, api_error("MATERIAL_THEME_NOT_FOUND"), 404)


class MaterialThemeConflict(Exception):
    """主题已被其它窗口更新（CAS 失败）。API 层转成 409 + `revision`。"""

    def __init__(self, current: int) -> None:
        self.current = current
        super().__init__(api_error("MATERIAL_THEME_REVISION_CONFLICT"))


class MaterialThemeInUse(Exception):
    """主题仍被仪表盘引用（删除被拒）。API 层转成 409 + `projects`。"""

    def __init__(self, projects: list[str]) -> None:
        self.projects = list(projects)
        super().__init__(api_error("MATERIAL_THEME_IN_USE"))


def texture_ids(theme: dict[str, Any] | None) -> set[str]:
    """主题里引用到的贴图 id 集合（引用计数用）。"""
    ids: set[str] = set()
    slots = (theme or {}).get("slots")
    if not isinstance(slots, dict):
        return ids
    for slot in slots.values():
        if isinstance(slot, dict):
            texture_id = slot.get("textureId")
            if isinstance(texture_id, str) and texture_id:
                ids.add(texture_id)
    return ids


def _clamp(value: object, low: float, high: float) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if math.isnan(number):
        return None
    return min(high, max(low, number))


def normalize_theme(
    payload: object,
    *,
    materials: MaterialStore,
    previous: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """校验并归一化主题内容（不含 id / revision / updatedAt，那三个由存储层给）。"""
    if not isinstance(payload, dict):
        raise theme_error("主题内容必须是对象。")
    name = str(payload.get("name") or "").strip()
    if not name:
        raise theme_error("请填写主题名称。")
    if len(name) > THEME_NAME_LIMIT:
        raise theme_error(f"主题名称不得超过 {THEME_NAME_LIMIT} 个字符。")
    base_style = str(payload.get("baseStyle") or "default")
    if base_style not in LIGHTING_THEMES:
        raise theme_error("基底风格无效。")
    raw_slots = payload.get("slots")
    if raw_slots is None:
        raw_slots = {}
    if not isinstance(raw_slots, dict):
        raise theme_error("slots 必须是对象。")
    unknown = sorted(set(raw_slots) - MATERIAL_THEME_SLOTS)
    if unknown:
        raise theme_error(f"未知材质槽：{'、'.join(unknown)}。")

    slots: dict[str, dict[str, Any]] = {}
    for slot_name, raw in raw_slots.items():
        if not isinstance(raw, dict):
            raise theme_error(f"材质槽 {slot_name} 的内容必须是对象。")
        entry: dict[str, Any] = {}
        color = raw.get("color")
        texture_id = raw.get("textureId")
        if color is not None and texture_id is not None:
            raise theme_error(f"材质槽 {slot_name} 不能同时指定颜色与贴图。")
        if color is not None:
            if not isinstance(color, str) or not _COLOR.match(color):
                raise theme_error(f"材质槽 {slot_name} 的颜色必须是 #RRGGBB。")
            entry["color"] = color.lower()
        flags = SLOT_FLAGS.get(slot_name, {})
        if texture_id is not None:
            if not flags.get("texture"):
                raise theme_error(f"材质槽 {slot_name} 不支持贴图，请改用纯色。")
            if not isinstance(texture_id, str) or not (
                MATERIAL_ID.match(texture_id) or BUILTIN_MATERIAL_ID.match(texture_id)
            ):
                raise theme_error(f"材质槽 {slot_name} 的贴图 id 无效。")
            if not materials.exists(texture_id):
                raise theme_error(f"材质槽 {slot_name} 引用了不存在的贴图。")
            entry["textureId"] = texture_id
        for key, (low, high) in SLOT_BOUNDS.items():
            value = _clamp(raw.get(key), low, high)
            if value is None:
                continue
            if key == "rotation" and value and not flags.get("rotate"):
                raise theme_error(f"材质槽 {slot_name} 不支持旋转。")
            if key == "scaleMeters" and value != 1.0 and not flags.get("texture"):
                # 平铺尺寸只对贴图有意义：不允许贴图的槽存它只会误导后续读取方。
                continue
            entry[key] = round(value, 4)
        if raw.get("mirror") is True:
            if not flags.get("mirror"):
                raise theme_error(f"材质槽 {slot_name} 不支持镜像平铺。")
            entry["mirror"] = True
        if entry:
            slots[slot_name] = entry

    # 归一化后与上一版完全一致时保留上一版（避免「打开就变脏」）。
    if previous is not None:
        previous_body = {key: previous.get(key) for key in ("name", "baseStyle", "slots")}
        if previous_body == {"name": name, "baseStyle": base_style, "slots": slots}:
            return {
                "name": previous.get("name"),
                "baseStyle": previous.get("baseStyle"),
                "slots": previous.get("slots") or {},
                "unchanged": True,
            }
    return {"name": name, "baseStyle": base_style, "slots": slots, "unchanged": False}


@dataclass
class MaterialTheme:
    """一条主题记录。"""

    theme_id: str
    revision: int
    updated_at: str
    name: str
    base_style: str
    slots: dict[str, Any] = field(default_factory=dict)

    def as_document(self) -> dict[str, Any]:
        return {
            "schemaVersion": 1,
            "id": self.theme_id,
            "revision": self.revision,
            "updatedAt": self.updated_at,
            "name": self.name,
            "baseStyle": self.base_style,
            "slots": self.slots,
        }

    def as_summary(self) -> dict[str, Any]:
        return {
            "id": self.theme_id,
            "revision": self.revision,
            "updatedAt": self.updated_at,
            "name": self.name,
            "baseStyle": self.base_style,
            "slots": self.slots,
        }


class MaterialThemeStore:
    """文件型主题库（一把写锁 + 原子替换）。"""

    def __init__(self, root: Path, materials: MaterialStore) -> None:
        self.root = Path(root)
        self.materials = materials
        self.mutation_lock = threading.RLock()

    def ensure_dirs(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.root, 0o700)
        except OSError:  # pragma: no cover
            logger.debug("收紧材质主题目录权限失败：%s", self.root, exc_info=True)

    def theme_path(self, hex_id: str) -> Path:
        return self.root / f"{hex_id}.json"

    # ── 读 ──────────────────────────────────────────────────────────────
    def _read(self, hex_id: str) -> MaterialTheme | None:
        try:
            payload = json.loads(self.theme_path(hex_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(payload, dict):
            return None
        theme_id = str(payload.get("id") or "")
        if theme_id != f"mtheme:{hex_id}":
            return None
        revision = payload.get("revision")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            return None
        slots = payload.get("slots")
        if not isinstance(slots, dict):
            slots = {}
        return MaterialTheme(
            theme_id=theme_id,
            revision=revision,
            updated_at=str(payload.get("updatedAt") or ""),
            name=str(payload.get("name") or ""),
            base_style=str(payload.get("baseStyle") or "default"),
            slots={key: value for key, value in slots.items() if key in MATERIAL_THEME_SLOTS},
        )

    def list_themes(self) -> list[MaterialTheme]:
        self.ensure_dirs()
        themes: list[MaterialTheme] = []
        for entry in self.root.iterdir():
            if not entry.is_file() or not _THEME_FILE.match(entry.name):
                continue
            theme = self._read(entry.stem)
            if theme is not None:
                themes.append(theme)
        themes.sort(key=lambda item: item.updated_at, reverse=True)
        return themes

    def get(self, theme_id: str) -> MaterialTheme | None:
        if not THEME_ID.match(theme_id):
            return None
        return self._read(theme_id[7:])

    def exists(self, theme_id: str) -> bool:
        return THEME_ID.match(theme_id) is not None and self.theme_path(theme_id[7:]).is_file()

    def revision_for(self, theme_ids: set[str] | list[str]) -> str:
        """把一组主题的修订号汇总成一个稳定字符串（项目 revision 用）。

        没有主题时返回空串，调用方据此省略字段（与「主题功能未使用」区分开）。
        """
        parts: list[str] = []
        for theme_id in sorted(set(theme_ids)):
            if not THEME_ID.match(theme_id):
                continue
            theme = self.get(theme_id)
            if theme is None:
                parts.append(f"{theme_id}:-")
                continue
            parts.append(f"{theme_id}:{theme.revision}")
        return ",".join(parts)

    # ── 写 ──────────────────────────────────────────────────────────────
    def _write(self, theme: MaterialTheme) -> MaterialTheme:
        self.ensure_dirs()
        hex_id = theme.theme_id[7:]
        temporary = self.root / f".theme-{hex_id}.tmp"
        temporary.write_text(json.dumps(theme.as_document(), ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(temporary, 0o600)
        except OSError:  # pragma: no cover
            logger.debug("收紧主题临时文件权限失败：%s", temporary, exc_info=True)
        os.replace(temporary, self.theme_path(hex_id))
        return theme

    def create(self, payload: object) -> MaterialTheme:
        body = normalize_theme(payload, materials=self.materials)
        hex_id = os.urandom(16).hex()
        theme = MaterialTheme(
            theme_id=f"mtheme:{hex_id}",
            revision=1,
            updated_at=datetime.now(UTC).isoformat(),
            name=str(body["name"]),
            base_style=str(body["baseStyle"]),
            slots=dict(body["slots"]),
        )
        with self.mutation_lock:
            return self._write(theme)

    def update(self, theme_id: str, payload: object) -> MaterialTheme:
        if not THEME_ID.match(theme_id):
            raise theme_not_found()
        with self.mutation_lock:
            current = self.get(theme_id)
            if current is None:
                raise theme_not_found()
            expected = payload.get("revision") if isinstance(payload, dict) else None
            if isinstance(expected, bool) or not isinstance(expected, int):
                raise theme_error("更新主题必须携带 revision。")
            if expected != current.revision:
                raise MaterialThemeConflict(current.revision)
            body = normalize_theme(
                payload,
                materials=self.materials,
                previous={
                    "name": current.name,
                    "baseStyle": current.base_style,
                    "slots": current.slots,
                },
            )
            if body.get("unchanged"):
                return current
            updated = MaterialTheme(
                theme_id=theme_id,
                revision=current.revision + 1,
                updated_at=datetime.now(UTC).isoformat(),
                name=str(body["name"]),
                base_style=str(body["baseStyle"]),
                slots=dict(body["slots"]),
            )
            return self._write(updated)

    def delete(self, theme_id: str) -> bool:
        if not THEME_ID.match(theme_id):
            return False
        with self.mutation_lock:
            path = self.theme_path(theme_id[7:])
            if not path.is_file():
                return False
            path.unlink()
            return True

    def recover(self) -> dict[str, int]:
        """启动自愈：清临时文件、丢掉无法解析的主题文件。"""
        stats = {"temporary": 0, "invalid": 0}
        self.ensure_dirs()
        with self.mutation_lock:
            for entry in list(self.root.iterdir()):
                if _TMP_FILE.match(entry.name):
                    entry.unlink(missing_ok=True)
                    stats["temporary"] += 1
                    continue
                if not entry.is_file() or not _THEME_FILE.match(entry.name):
                    continue
                if self._read(entry.stem) is None:
                    entry.unlink(missing_ok=True)
                    stats["invalid"] += 1
        return stats


def validate_restored_themes(root: Path, materials: MaterialStore) -> list[str]:
    """备份恢复后校验主题文件；返回被移除的相对文件名（供日志与自检）。"""
    removed: list[str] = []
    store_root = Path(root)
    if not store_root.exists():
        return removed
    for entry in store_root.iterdir():
        if entry.is_dir() or _TMP_FILE.match(entry.name):
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        if not _THEME_FILE.match(entry.name):
            entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        try:
            payload = json.loads(entry.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        if not isinstance(payload, dict) or str(payload.get("id") or "") != f"mtheme:{entry.stem}":
            entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        missing = [texture for texture in texture_ids(payload) if not materials.exists(texture)]
        if missing:
            # 贴图丢了就保留主题（降级为「该槽回落到基底」），不删整条主题：
            # 删主题会让引用它的仪表盘直接丢配置，比少一层贴图严重得多。
            logger.warning("主题 %s 引用了缺失的贴图：%s", entry.stem, "、".join(sorted(missing)))
    return removed
