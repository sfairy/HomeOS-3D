"""材质纹理库：内置材质目录 + 用户上传的 WebP 贴图（上游 `materials.py`）。

## 职责边界

- **内置材质**：不下发到后端存储，直接读前端的
  ``<frontend_dir>/static/3d-studio/materials/library/catalog.json``；
  响应里给带 ``sha256`` 的版本化 URL，浏览器按内容寻址缓存。
- **用户材质**：``data/assets/materials/<32hex>/{meta.json,texture.webp,thumb.webp}``。
  id 形如 ``mat:<32hex>``，只允许「一张图、一个尺寸档」，不允许动画、
  不允许额外文件 —— 清单固定三个文件名，恢复时逐个校验。

## 为什么用目录而不是数据库

与 :mod:`domains.studio3d.models` 同理：备份还原只需拷目录，不依赖数据库版本；
条目数很少（上限 80），一次 ``readdir`` 足够；写索引反而多一个会半更新的一致性点。
目录名即 id，``meta.json`` 只放展示名、类别、尺寸与时间戳。

## 并发

所有写入走 ``mutation_lock``。删除用户材质前必须由调用方确认「没有主题引用它」
（引用扫描在 :mod:`api.materials`），否则会出现「主题还在、贴图没了」的悬空引用。
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.studio3d.materials")

#: 前端内置材质库在产物里的相对位置（`/static/3d-studio/materials/library`）。
MATERIAL_LIBRARY_PATH = "static/3d-studio/materials/library"

#: 用户材质 id：``mat:<32 位小写 hex>``（与 API 路径同一正则）。
MATERIAL_ID = re.compile(r"^mat:[0-9a-f]{32}$")
#: 内置材质 id：``builtin-mat:<slug>``（slug 只允许小写字母/数字/连字符）。
BUILTIN_MATERIAL_ID = re.compile(r"^builtin-mat:[a-z0-9]+(?:-[a-z0-9]+)*$")

#: 单张上传图的上限。贴图不是照片墙，8 MiB 足够 4096² 的源图。
MAX_UPLOAD_BYTES = 8 * 1024 * 1024
#: 用户材质条目上限。
MAX_ITEMS = 80
#: 用户材质库总量上限。
MAX_LIBRARY_BYTES = 50 * 1024 * 1024
#: 源图像素上限（解码前先看尺寸，避免解压炸弹）。
MAX_SOURCE_PIXELS = 16_000_000

#: 落盘文件名。顺序即恢复校验顺序。
TEXTURE_NAME = "texture.webp"
THUMB_NAME = "thumb.webp"
META_NAME = "meta.json"
#: 目录项白名单：多一个文件都视为「不是我们的目录」。
ITEM_FILES = frozenset({TEXTURE_NAME, THUMB_NAME, META_NAME})
#: 上传/删除过程中的临时前缀（恢复时清理）。
TMP_PREFIX = ".upload-"
DELETED_PREFIX = ".deleted-"

#: 目标尺寸档：地面类要更细（铺满整层），其余 512 足够。
TARGET_SIZES = {"standard": 512, "floor": 1024}
#: 缩略图边长。
THUMB_SIZE = 192

MATERIAL_CONTENT_TYPE = "image/webp"

_SAFE_LABEL = re.compile(r"[\x00-\x1f\x7f]")


@dataclass(frozen=True, slots=True)
class MaterialRecord:
    """一条材质记录（内置或用户上传）。"""

    material_id: str
    name: str
    category: str
    target: str = "standard"
    #: 原始（源图）字节数；内置材质为产物文件大小。
    source_bytes: int = 0
    created_at: float = 0.0
    #: 内置材质在 `library/` 下的相对路径（`textures/xxx.webp`）。
    file: str = ""
    #: 内容指纹：用户材质是 texture.webp 的 sha256，内置来自 catalog。
    sha256: str = ""

    @property
    def is_builtin(self) -> bool:
        return self.material_id.startswith("builtin-mat:")

    @property
    def hex_id(self) -> str:
        """用户材质的 32 位 hex（API 路径不带 `mat:` 前缀）。"""
        return self.material_id[4:]


def normalize_material_name(raw: object) -> str:
    text = _SAFE_LABEL.sub("", str(raw or "")).strip()
    text = re.sub(r"\s+", " ", text)
    return (text or "自定义材质")[:48]


def normalize_category(raw: object) -> str:
    text = str(raw or "").strip().lower()
    if text in {"wood", "stone", "wall", "fabric", "textile", "outdoor", "metal", "glass"}:
        return text
    return "wood"


def normalize_target(raw: object) -> str:
    return "floor" if str(raw or "").strip().lower() == "floor" else "standard"


def material_error(reason: str) -> BusinessException:
    return BusinessException(
        ErrorCode.VALIDATION_FAILED,
        api_error("MATERIAL_INVALID", reason),
        422,
    )


def material_too_large_error(limit: int) -> BusinessException:
    return BusinessException(
        ErrorCode.VALIDATION_FAILED,
        api_error("MATERIAL_TOO_LARGE", f"{max(1, limit // (1024 * 1024))} MB"),
        413,
    )


def material_not_found() -> BusinessException:
    return BusinessException(ErrorCode.NOT_FOUND, api_error("MATERIAL_NOT_FOUND"), 404)


def _load_pillow():
    """按需导入 Pillow（模块级导入会把冷启动拖慢，同 ``api/assets.py``）。"""
    from PIL import Image, UnidentifiedImageError

    return Image, UnidentifiedImageError


def _sha256_file(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _process_texture(source: Path, texture_path: Path, thumb_path: Path, size: int) -> None:
    """把上传图裁成正方形 WebP（主体色纹理，不需要保留原比例）。"""
    Image, UnidentifiedImageError = _load_pillow()
    try:
        with Image.open(source) as probe:
            width, height = probe.size
            if width <= 0 or height <= 0:
                raise material_error("图片尺寸无效。")
            if width * height > MAX_SOURCE_PIXELS:
                raise material_error("图片像素过大，请压缩后再上传。")
            if getattr(probe, "is_animated", False):
                raise material_error("不支持动图，请上传静态图片。")
    except (UnidentifiedImageError, OSError) as error:
        raise material_error("无法识别的图片格式，请使用 JPG、PNG 或 WebP。") from error

    with Image.open(source) as image:
        rgb = image.convert("RGB")
        side = min(rgb.size)
        left = (rgb.size[0] - side) // 2
        top = (rgb.size[1] - side) // 2
        square = rgb.crop((left, top, left + side, top + side))
        square.resize((size, size), Image.Resampling.LANCZOS).save(
            texture_path, format="WEBP", quality=88, method=4
        )
        square.resize((min(THUMB_SIZE, size),) * 2, Image.Resampling.LANCZOS).save(
            thumb_path, format="WEBP", quality=82, method=4
        )


class MaterialStore:
    """用户材质库（目录 + 一把写锁 + 内置目录只读视图）。"""

    def __init__(self, root: Path, frontend_dir: Path) -> None:
        self.root = Path(root)
        self.frontend_dir = Path(frontend_dir)
        self.mutation_lock = threading.RLock()
        self._builtin_cache: tuple[float, list[MaterialRecord]] | None = None

    # ── 目录 ────────────────────────────────────────────────────────────
    def ensure_dirs(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.root, 0o700)
        except OSError:  # pragma: no cover - 非 POSIX
            logger.debug("收紧材质库目录权限失败：%s", self.root, exc_info=True)

    def item_dir(self, hex_id: str) -> Path:
        return self.root / hex_id

    def texture_path(self, hex_id: str) -> Path:
        return self.item_dir(hex_id) / TEXTURE_NAME

    def thumb_path(self, hex_id: str) -> Path:
        return self.item_dir(hex_id) / THUMB_NAME

    # ── 内置材质 ────────────────────────────────────────────────────────
    @property
    def builtin_catalog_path(self) -> Path:
        return self.frontend_dir / MATERIAL_LIBRARY_PATH / "catalog.json"

    def builtin_materials(self) -> list[MaterialRecord]:
        """读前端 `catalog.json`（按 mtime 缓存）。产物缺失时返回空列表。"""
        path = self.builtin_catalog_path
        try:
            mtime = path.stat().st_mtime
        except OSError:
            logger.debug("内置材质目录不存在（未走构建？）：%s", path, exc_info=True)
            return []
        if self._builtin_cache and self._builtin_cache[0] == mtime:
            return self._builtin_cache[1]
        records: list[MaterialRecord] = []
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            for raw in payload.get("materials") or []:
                material_id = str(raw.get("id") or "")
                if not BUILTIN_MATERIAL_ID.match(material_id):
                    continue
                records.append(
                    MaterialRecord(
                        material_id=material_id,
                        name=normalize_material_name(raw.get("name")),
                        category=normalize_category(raw.get("category")),
                        target="standard",
                        file=str(raw.get("file") or ""),
                        sha256=str(raw.get("sha256") or ""),
                    )
                )
        except (OSError, ValueError, TypeError):
            logger.warning("内置材质目录无法解析，按空库继续：%s", path)
            records = []
        self._builtin_cache = (mtime, records)
        return records

    def builtin(self, material_id: str) -> MaterialRecord | None:
        return next((item for item in self.builtin_materials() if item.material_id == material_id), None)

    # ── 用户材质查询 ────────────────────────────────────────────────────
    def _read_meta(self, hex_id: str) -> MaterialRecord | None:
        meta_path = self.item_dir(hex_id) / META_NAME
        try:
            payload = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return MaterialRecord(
            material_id=f"mat:{hex_id}",
            name=normalize_material_name(payload.get("name")),
            category=normalize_category(payload.get("category")),
            target=normalize_target(payload.get("target")),
            source_bytes=int(payload.get("sourceBytes") or 0),
            created_at=float(payload.get("createdAt") or 0.0),
            sha256=str(payload.get("sha256") or ""),
        )

    def list_uploaded(self) -> list[MaterialRecord]:
        self.ensure_dirs()
        records: list[MaterialRecord] = []
        try:
            entries = list(self.root.iterdir())
        except OSError:  # pragma: no cover - 目录不可读
            return []
        for entry in entries:
            if not entry.is_dir() or not re.fullmatch(r"[0-9a-f]{32}", entry.name):
                continue
            if not (entry / TEXTURE_NAME).is_file():
                continue
            record = self._read_meta(entry.name)
            if record is not None:
                records.append(record)
        records.sort(key=lambda item: item.created_at, reverse=True)
        return records

    def get(self, material_id: str) -> MaterialRecord | None:
        if BUILTIN_MATERIAL_ID.match(material_id):
            return self.builtin(material_id)
        if not MATERIAL_ID.match(material_id):
            return None
        hex_id = material_id[4:]
        if not self.texture_path(hex_id).is_file():
            return None
        return self._read_meta(hex_id)

    def exists(self, material_id: str) -> bool:
        return self.get(material_id) is not None

    def total_bytes(self) -> int:
        total = 0
        for record in self.list_uploaded():
            total += self.texture_path(record.hex_id).stat().st_size if self.texture_path(record.hex_id).exists() else 0
        return total

    # ── 用户材质写入 ────────────────────────────────────────────────────
    def store(self, hex_id: str, name: object, category: object, target: object, source: Path) -> MaterialRecord:
        """把已落盘的源图处理成材质目录。调用方已完成鉴权与体积限制。"""
        if not re.fullmatch(r"[0-9a-f]{32}", hex_id):
            raise material_error("材质 id 格式无效。")
        with self.mutation_lock:
            if len(self.list_uploaded()) >= MAX_ITEMS:
                raise BusinessException(
                    ErrorCode.CONFLICT,
                    api_error("MATERIAL_QUOTA", f"材质数量已达上限（{MAX_ITEMS}）。"),
                    409,
                )
            if self.total_bytes() + MAX_UPLOAD_BYTES > MAX_LIBRARY_BYTES:
                raise BusinessException(
                    ErrorCode.CONFLICT,
                    api_error("MATERIAL_QUOTA", "材质库总大小已达上限，请先删除不用的材质。"),
                    409,
                )
            size = TARGET_SIZES[normalize_target(target)]
            staging = self.root / f"{TMP_PREFIX}{hex_id}"
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)
            staging.mkdir(parents=True, exist_ok=True)
            try:
                _process_texture(source, staging / TEXTURE_NAME, staging / THUMB_NAME, size)
                digest = _sha256_file(staging / TEXTURE_NAME)
                record = MaterialRecord(
                    material_id=f"mat:{hex_id}",
                    name=normalize_material_name(name),
                    category=normalize_category(category),
                    target=normalize_target(target),
                    source_bytes=source.stat().st_size if source.exists() else 0,
                    created_at=time.time(),
                    sha256=digest,
                )
                (staging / META_NAME).write_text(
                    json.dumps(
                        {
                            "schemaVersion": 1,
                            "name": record.name,
                            "category": record.category,
                            "target": record.target,
                            "sourceBytes": record.source_bytes,
                            "createdAt": record.created_at,
                            "sha256": record.sha256,
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                    encoding="utf-8",
                )
                for path in staging.iterdir():
                    try:
                        os.chmod(path, 0o600)
                    except OSError:  # pragma: no cover
                        logger.debug("收紧材质文件权限失败：%s", path, exc_info=True)
                os.replace(staging, self.item_dir(hex_id))
            except Exception:
                shutil.rmtree(staging, ignore_errors=True)
                raise
            return record

    def remove(self, material_id: str) -> bool:
        """删除用户材质。调用方必须先确认没有主题引用（引用扫描在 API 层）。"""
        if not MATERIAL_ID.match(material_id):
            return False
        hex_id = material_id[4:]
        with self.mutation_lock:
            directory = self.item_dir(hex_id)
            if not directory.exists():
                return False
            tombstone = self.root / f"{DELETED_PREFIX}{hex_id}"
            shutil.rmtree(tombstone, ignore_errors=True)
            try:
                os.replace(directory, tombstone)
            except OSError as error:
                raise BusinessException(ErrorCode.DB_ERROR, "材质删除失败，请稍后重试。", 500) from error
        # 墓碑只是为了让「正在被引用的删除」有可辨认的中间态；这里没有索引，
        # 直接删掉即可（目录名带 DELETED_PREFIX，list_uploaded 不会读到）。
        shutil.rmtree(self.root / f"{DELETED_PREFIX}{hex_id}", ignore_errors=True)
        return True

    # ── 恢复 ────────────────────────────────────────────────────────────
    def recover(self) -> dict[str, int]:
        """启动自愈：清临时目录、把「缺文件」的目录移除。

        返回统计供启动日志使用。**不**恢复墓碑：删除就是删除。
        """
        stats = {"temporary": 0, "incomplete": 0}
        self.ensure_dirs()
        with self.mutation_lock:
            for candidate in self.root.iterdir():
                if not candidate.is_dir():
                    continue
                if candidate.name.startswith(TMP_PREFIX):
                    shutil.rmtree(candidate, ignore_errors=True)
                    stats["temporary"] += 1
                    continue
                if candidate.name.startswith(DELETED_PREFIX):
                    shutil.rmtree(candidate, ignore_errors=True)
                    continue
                if not re.fullmatch(r"[0-9a-f]{32}", candidate.name):
                    continue
                present = {entry.name for entry in candidate.iterdir() if entry.is_file()}
                if not ITEM_FILES.issubset(present):
                    shutil.rmtree(candidate, ignore_errors=True)
                    stats["incomplete"] += 1
        return stats


def material_response(record: MaterialRecord, *, thumb: bool = False) -> dict[str, object]:
    """API 响应体。内置材质给 sha256 版本化静态路径，用户材质给 API 路径。"""
    if record.is_builtin:
        version = record.sha256[:16] if record.sha256 else ""
        suffix = f"?v={version}" if version else ""
        base = f"/static/3d-studio/materials/library/{record.file}"
        return {
            "id": record.material_id,
            "name": record.name,
            "category": record.category,
            "builtin": True,
            "url": f"{base}{suffix}",
            "thumbUrl": f"/static/3d-studio/materials/library/thumbs/{Path(record.file).name}{suffix}",
            "sha256": record.sha256,
        }
    hex_id = record.hex_id
    return {
        "id": record.material_id,
        "name": record.name,
        "category": record.category,
        "target": record.target,
        "builtin": False,
        "url": f"/api/v1/materials/user/{hex_id}{'/thumb' if thumb else ''}",
        "thumbUrl": f"/api/v1/materials/user/{hex_id}/thumb",
        "sha256": record.sha256,
    }


def validate_restored_materials(root: Path) -> list[str]:
    """备份恢复后校验材质目录；返回被移除的相对路径列表（供日志与自检）。"""
    removed: list[str] = []
    store_root = Path(root)
    if not store_root.exists():
        return removed
    for entry in store_root.iterdir():
        if not entry.is_dir():
            continue
        if entry.name.startswith((TMP_PREFIX, DELETED_PREFIX)) or not re.fullmatch(r"[0-9a-f]{32}", entry.name):
            shutil.rmtree(entry, ignore_errors=True)
            removed.append(entry.name)
            continue
        present = {item.name for item in entry.iterdir() if item.is_file()}
        if not ITEM_FILES.issubset(present):
            shutil.rmtree(entry, ignore_errors=True)
            removed.append(entry.name)
    return removed
