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

- **槽位与字段白名单**：只有 :data:`SLOT_FIELDS` 里声明的槽位与字段能写；未知槽位、
  槽位内不支持的字段直接拒绝，不静默丢弃。
- **颜色与贴图可共存**：同时给出 `color` 与 `textureId` 时，`color` 作为贴图染色
  （`map * tint`）；选新贴图/清贴图由工作台负责，后端只校验合法性与类型。
- **严格数值校验**：`scaleMeters`/`roughness`/`metalness`/`tone` 超出范围直接拒绝，
  不做夹取；`rotation` 仅允许整数 0/90/180/270；`mirror` 必须为布尔值。
- **贴图分辨率**：非地面槽（:data:`FLOOR_RESOLUTION_SLOTS` 之外）只允许 ≤512px 的贴图。
- **遗留兼容**：读取/备份预检以 ``allow_retired_ground=True`` 剔除旧主题里的
  ``envGround`` 槽位；保存/新建不接受该槽位。
- **修订号独立**：主题的 `revision` 与仪表盘草稿无关；项目侧通过
  `revision_for(theme_ids)` 汇总，主题一改，引用它的项目 revision 就变。

## 存储

`data/assets/material-themes/<hex>.json`，临时文件 `.theme-<hex>.tmp` 写完后 `os.replace`。
不建索引：条目数远小于材质数，`readdir` + 读 JSON 足够，且少一个会半更新的一致性点。
"""

from __future__ import annotations

import json
import logging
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

#: 槽位允许的字段集合（与上游 `material_themes.py` 的 SLOT_FIELDS 逐项一致）。
_BASIC = frozenset({"color", "roughness"})
_METALLIC = _BASIC | {"metalness"}
_LIGHT_TEXTURE = _BASIC | {"textureId", "scaleMeters"}
_TEXTURED = _LIGHT_TEXTURE | {"rotation", "mirror"}
_FLOOR = _TEXTURED | {"tone"}

SLOT_FIELDS: dict[str, frozenset[str]] = {
    "floorWood": _FLOOR,
    "floorTile": _FLOOR,
    "wall": _LIGHT_TEXTURE,
    "wallTop": _BASIC,
    "cabinetWood": _TEXTURED,
    "furnitureWood": _TEXTURED,
    "woodDark": _TEXTURED,
    "countertop": _TEXTURED,
    "sofaFabric": _TEXTURED,
    "bedding": _TEXTURED,
    "softAccent": _TEXTURED,
    "rug": _TEXTURED,
    "curtain": _LIGHT_TEXTURE,
    "interiorDoor": _BASIC,
    "entryDoor": _BASIC,
    "metalFrame": _METALLIC,
    "appliance": _METALLIC,
    "courtyardGrass": _LIGHT_TEXTURE,
    "courtyardStone": _TEXTURED,
    "courtyardWood": _TEXTURED,
}

#: 仅这些地面槽允许使用 1024px 贴图，其余槽位上限 512px。
FLOOR_RESOLUTION_SLOTS: frozenset[str] = frozenset({"floorWood", "floorTile", "courtyardStone"})

#: 主题名长度上限（按字符数，1..40）。
THEME_NAME_LIMIT = 40

#: 数值范围（严格校验，不做夹取）。
NUMBERS: dict[str, tuple[float, float]] = {
    "scaleMeters": (0.15, 6.0),
    "roughness": (0.08, 1.0),
    "metalness": (0.0, 1.0),
    "tone": (-20.0, 20.0),
}

#: 旋转枚举。
_ROTATIONS = (0, 90, 180, 270)

#: 旧版槽位：仅在读取 / 备份预检时静默剔除。
_RETIRED_SLOTS = frozenset({"envGround"})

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


def _valid_value(key: str, value: object) -> bool:
    """字段值校验（对齐上游 `_valid_value`）：颜色 / 贴图 id / 布尔 / 旋转枚举 / 数值范围。"""
    if key == "color":
        return isinstance(value, str) and bool(_COLOR.fullmatch(value))
    if key == "textureId":
        return value is None or (
            isinstance(value, str)
            and len(value) <= 80
            and bool(MATERIAL_ID.fullmatch(value) or BUILTIN_MATERIAL_ID.fullmatch(value))
        )
    if key == "mirror":
        return type(value) is bool
    if key == "rotation":
        return type(value) is int and value in _ROTATIONS
    low: float
    high: float
    low, high = NUMBERS[key]
    # 排除 bool（bool 是 int 子类）与 NaN / Infinity：比较运算对 NaN 恒为 False，Infinity 会超出上界。
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    value_f: float = float(value)
    return low <= value_f <= high


def normalize_theme(
    payload: object,
    *,
    materials: MaterialStore,
    previous: dict[str, Any] | None = None,
    allow_retired_ground: bool = False,
) -> dict[str, Any]:
    """校验并归一化主题内容（不含 id / revision / updatedAt，那三个由存储层给）。"""
    if not isinstance(payload, dict):
        raise theme_error("材质主题格式不正确。")
    raw_name = payload.get("name")
    name = raw_name.strip() if isinstance(raw_name, str) else ""
    if (
        not isinstance(raw_name, str)
        or not (1 <= len(name) <= THEME_NAME_LIMIT)
        or any(ord(char) < 32 or ord(char) == 127 for char in name)
    ):
        raise theme_error("请输入 1–40 个字符的主题名称。")
    base_style = payload.get("baseStyle")
    if not isinstance(base_style, str) or base_style not in LIGHTING_THEMES:
        raise theme_error("请选择可用的基底风格。")
    raw_slots = payload.get("slots")
    if raw_slots is None:
        raw_slots = {}
    if not isinstance(raw_slots, dict):
        raise theme_error("材质主题含有未知槽位。")
    if allow_retired_ground:
        raw_slots = {key: value for key, value in raw_slots.items() if key not in _RETIRED_SLOTS}
    if set(raw_slots) - SLOT_FIELDS.keys():
        raise theme_error("材质主题含有未知槽位。")

    slots: dict[str, dict[str, Any]] = {}
    for slot_name, overrides in raw_slots.items():
        if not isinstance(overrides, dict) or (set(overrides) - SLOT_FIELDS[slot_name]):
            raise theme_error(f"槽位 {slot_name} 包含不支持的设置。")
        if not all(_valid_value(key, item) for key, item in overrides.items()):
            raise theme_error(f"槽位 {slot_name} 的材质参数无效。")
        if overrides:
            entry = dict(overrides)
            if "color" in overrides:
                entry["color"] = overrides["color"].lower()
            slots[slot_name] = entry
        texture_id = overrides.get("textureId")
        if texture_id is None:
            continue
        texture = materials.get(texture_id)
        if texture is None:
            raise theme_error("主题引用的贴图已不存在，请重新选择。")
        width = int(getattr(texture, "width", 512) or 512)
        if width > 512 and slot_name not in FLOOR_RESOLUTION_SLOTS:
            raise theme_error(f"槽位 {slot_name} 仅支持不超过 512 像素的贴图，请按常规材质上传。")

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

    # ── 读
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
        try:
            body = normalize_theme(
                payload,
                materials=self.materials,
                allow_retired_ground=True,
            )
        except Exception:
            return None
        return MaterialTheme(
            theme_id=theme_id,
            revision=revision,
            updated_at=str(payload.get("updatedAt") or ""),
            name=str(body["name"]),
            base_style=str(body["baseStyle"]),
            slots=dict(body["slots"]),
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

    # ── 写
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


def validate_restored_themes(
    root: Path,
    materials: MaterialStore,
    references: set[str] | None = None,
    *,
    strict: bool = False,
) -> list[str]:
    """备份恢复时校验主题文件并清理失效引用；返回被移除的相对文件名（供日志与自检）。

    与上游对齐的口径：
    - 主题文件必须是合法 JSON、``id`` 与文件名一致、``revision`` 为正整数、
      ``updatedAt`` 可解析；
    - 槽位引用的贴图缺失时**移除该槽位并原子写回**（降级为基底），不静默留下悬空引用；
    - 无法解析 / 结构损坏的主题文件移除并记录（被草稿引用时由备份恢复层直接拒绝）。

    ``strict=True`` 用于备份恢复前的预检（对齐上游 ``validate_restored_themes``）：
    不清理、不忽略任何损坏文件，缺文件 / 无法归一化 / 引用缺失直接抛 ``ValueError``。
    """
    removed: list[str] = []
    store_root = Path(root)
    if strict:
        themes: set[str] = set()
        if store_root.exists():
            if not store_root.is_dir() or store_root.is_symlink():
                raise ValueError("备份的自定义材质主题文件不完整。")
            for entry in sorted(store_root.iterdir(), key=lambda item: item.name):
                if entry.is_symlink() or not entry.is_file() or not _THEME_FILE.match(entry.name):
                    raise ValueError("备份的自定义材质主题文件不完整。")
                theme_id = f"mtheme:{entry.stem}"
                try:
                    payload = json.loads(entry.read_text(encoding="utf-8"))
                except (OSError, ValueError) as error:
                    raise ValueError("备份的自定义材质主题文件不完整。") from error
                revision = payload.get("revision") if isinstance(payload, dict) else None
                try:
                    parsed_updated_at = (
                        datetime.fromisoformat(str(payload.get("updatedAt") or ""))
                        if isinstance(payload, dict)
                        else None
                    )
                except ValueError:
                    parsed_updated_at = None
                if (
                    not isinstance(payload, dict)
                    or str(payload.get("id") or "") != theme_id
                    or isinstance(revision, bool)
                    or not isinstance(revision, int)
                    or revision < 1
                    or parsed_updated_at is None
                    or not isinstance(payload.get("slots"), dict)
                ):
                    raise ValueError("备份的自定义材质主题文件不完整。")
                try:
                    normalize_theme(payload, materials=materials, allow_retired_ground=True)
                except Exception as error:
                    detail = str(error).strip() or "备份的自定义材质主题文件不完整。"
                    raise ValueError(detail) from error
                themes.add(theme_id)
        missing = sorted(set(references or ()) - themes)
        if missing:
            displayed = "、".join(missing[:10])
            if len(missing) > 10:
                displayed += f"等 {len(missing)} 项"
            raise ValueError(f"备份缺少仪表盘引用的自定义材质主题（{displayed}）。")
        return []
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
        revision = payload.get("revision") if isinstance(payload, dict) else None
        try:
            parsed_updated_at = (
                datetime.fromisoformat(str(payload.get("updatedAt") or ""))
                if isinstance(payload, dict)
                else None
            )
        except ValueError:
            parsed_updated_at = None
        if (
            not isinstance(payload, dict)
            or str(payload.get("id") or "") != f"mtheme:{entry.stem}"
            or isinstance(revision, bool)
            or not isinstance(revision, int)
            or revision < 1
            or parsed_updated_at is None
            or (payload.get("slots") is not None and not isinstance(payload.get("slots"), dict))
        ):
            entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        _slots_val = payload.get("slots")
        slots: dict[str, Any] = _slots_val if isinstance(_slots_val, dict) else {}
        cleaned_slots: dict[str, Any] = {}
        dropped: list[str] = []
        for slot_name, slot in slots.items():
            if slot_name in _RETIRED_SLOTS:
                # 旧版 `envGround` 槽位：读取/恢复时静默剔除，不算损坏。
                dropped.append(str(slot_name))
                continue
            if not isinstance(slot, dict):
                dropped.append(str(slot_name))
                continue
            texture_id = slot.get("textureId")
            if isinstance(texture_id, str) and texture_id and not materials.exists(texture_id):
                dropped.append(str(slot_name))
                continue
            cleaned_slots[slot_name] = slot
        if dropped:
            # 贴图丢了就保留主题（降级为「该槽回落到基底」），不删整条主题：删主题会让引用它的仪表盘直接丢配置，比少一层贴图严重得多；同时移除悬空引用避免下次读取继续报错。
            logger.warning(
                "主题 %s 引用了缺失的贴图或已废弃槽位，已移除槽位：%s",
                entry.stem,
                "、".join(sorted(dropped)),
            )
            payload["slots"] = cleaned_slots
        try:
            normalized = normalize_theme(payload, materials=materials, allow_retired_ground=True)
        except Exception:
            entry.unlink(missing_ok=True)
            removed.append(entry.name)
            continue
        if normalized["slots"] != slots:
            payload = {
                **payload,
                "name": normalized["name"],
                "baseStyle": normalized["baseStyle"],
                "slots": normalized["slots"],
            }
        if dropped or normalized["slots"] != slots:
            temporary = entry.with_name(f".{entry.name}.{os.getpid()}.tmp")
            try:
                temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
                os.chmod(temporary, 0o600)
                os.replace(temporary, entry)
            except OSError:
                temporary.unlink(missing_ok=True)
                logger.warning("写回清理后的主题失败：%s", entry.name, exc_info=True)
    return removed
