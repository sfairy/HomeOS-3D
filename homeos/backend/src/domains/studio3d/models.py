"""用户上传的静态 GLB 装饰模型库（「自定义」）。

职责边界（刻意很窄）：

- **存放**：``data/modules/interaction3d/models/<asset_id>.glb``；
- **索引**：同目录下的 ``library.json``（模型数极少，单文件足够，不必上数据库）；
- **引用**：场景里以 ``assetId`` 引用；删除走墓碑，保证「删了但还没保存的场景」不会立刻烂掉；
- **校验**：结构校验在 :mod:`model_glb`（只读字节，不落盘）。

为什么删除用墓碑而不是直接 unlink：

    用户在绘制页删掉一个装饰时，内存里的草稿仍引用着它；草稿下一次保存之前如果直接
    unlink，服务端在「保存时核对引用」阶段只能报错，用户还得手动清理。墓碑
    （``.deleted-<id>``）让「已删除但可能还被引用」这个短暂状态可表达：
    保存时的核对能明确区分「从未存在」与「刚被删掉」，给出可操作的提示。

并发：所有写入都走 :class:`ModelLibrary` 的 ``mutation_lock``（进程内一把锁）。
与 ``asset_catalog.mutation_lock`` 的语义相同 —— 「删除」与「保存时核对引用」
必须串行，否则会读到「目录已删、草稿仍引用」的中间态。
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path

from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.studio3d.models")

#: 模型 id：32 位小写 hex（与场景负载 / API 路径同一正则）。
MODEL_UUID = re.compile(r"^[0-9a-f]{32}$")

#: 单个模型的体积上限。12 MiB 足够放一个「家具级」静态装饰，又不至于让首屏拖垮。
MAX_MODEL_BYTES = 12 * 1024 * 1024

#: 墓碑保留时长。
TOMBSTONE_TTL_SECONDS = 7 * 24 * 60 * 60

#: 整个库的体积上限（含所有模型）。超过就要求用户先清理，而不是静默失败。
MAX_LIBRARY_BYTES = 128 * 1024 * 1024

#: 库内模型数量上限。绘制页的拖拽列表超过这个量级已经不可用。
MAX_LIBRARY_MODELS = 240

#: 展示名上限（与前端 ``USER_DECORATION_NAME_LIMIT`` 同口径）。
NAME_LIMIT = 64

MODEL_CONTENT_TYPE = "model/gltf-binary"
MODEL_SUFFIX = ".glb"
TMP_PREFIX = ".upload-"
DELETED_PREFIX = ".deleted-"
INDEX_NAME = "library.json"
#: 场景负载里「这个场景引用了哪些模型」的字段名（与前端一致）。
RETIRED_SCENE_KEY = "sceneModelIds"

_SAFE_LABEL = re.compile(r"[\x00-\x1f\x7f]")


@dataclass(frozen=True, slots=True)
class ModelRecord:
    """一条模型库记录（``library.json`` 的值）。"""

    asset_id: str
    name: str
    bytes: int
    #: 创建时间（epoch 秒），仅用于列表排序与排障。
    created_at: float = 0.0
    #: 是否由内置素材迁移而来（``builtin``）；用户上传为 ``False``。
    builtin: bool = False

    def as_payload(self) -> dict[str, object]:
        return {
            "assetId": self.asset_id,
            "name": self.name,
            "bytes": self.bytes,
            "createdAt": self.created_at,
            "builtin": self.builtin,
        }


def normalize_model_name(raw: object) -> str:
    """展示名净化：去控制字符、压空白、截断。空名回落「自定义」。"""
    text = _SAFE_LABEL.sub("", str(raw or "")).strip()
    text = re.sub(r"\s+", " ", text)
    if not text:
        return "自定义"
    return text[:NAME_LIMIT]


def model_error(reason: str) -> BusinessException:
    """构造「模型不合法」业务异常（携带稳定 ``apiErrorCode``）。"""
    return BusinessException(
        ErrorCode.VALIDATION_FAILED,
        api_error("STUDIO3D_MODEL_INVALID", reason),
        422,
    )


def model_too_large_error(limit: int) -> BusinessException:
    return BusinessException(
        ErrorCode.VALIDATION_FAILED,
        api_error("STUDIO3D_MODEL_TOO_LARGE", f"{limit // (1024 * 1024)} MiB"),
        413,
    )


class ModelLibrary:
    """装饰模型库（目录 + 索引 + 一把写锁）。

    无数据库依赖：索引是一份 JSON，读取时按 mtime 缓存，写入时原子替换。
    这样「备份还原」只需要拷目录，且不会因为数据库版本差异卡住。
    """

    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self.mutation_lock = threading.RLock()
        self._index_cache: dict[str, ModelRecord] | None = None
        self._index_mtime: float = -1.0

    # ── 目录
    def ensure_dirs(self) -> None:
        """创建目录并收紧权限（0600 文件 / 0700 目录口径与其它数据目录一致）。"""
        self.root.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.root, 0o700)
        except OSError:  # pragma: no cover - 非 POSIX 或权限受限
            logger.debug("收紧模型库目录权限失败（非 POSIX 或权限受限）：%s", self.root, exc_info=True)

    @property
    def index_path(self) -> Path:
        return self.root / INDEX_NAME

    def model_path(self, asset_id: str) -> Path:
        return self.root / f"{asset_id}{MODEL_SUFFIX}"

    def tombstone_path(self, asset_id: str) -> Path:
        return self.root / f"{DELETED_PREFIX}{asset_id}{MODEL_SUFFIX}"

    # ── 索引
    def _load_index(self) -> dict[str, ModelRecord]:
        try:
            stat = self.index_path.stat()
        except OSError:
            # 索引还不存在是常态（首次启动），不是故障。
            logger.debug("模型库索引尚不可读，按空库继续：%s", self.index_path, exc_info=True)
            self._index_cache = {}
            self._index_mtime = -1.0
            return {}
        if self._index_cache is not None and stat.st_mtime == self._index_mtime:
            return self._index_cache
        records: dict[str, ModelRecord] = {}
        try:
            payload = json.loads(self.index_path.read_text(encoding="utf-8"))
            items = payload.get("models") if isinstance(payload, dict) else None
            for raw in items or []:
                asset_id = str(raw.get("assetId") or "")
                if not MODEL_UUID.match(asset_id):
                    continue
                records[asset_id] = ModelRecord(
                    asset_id=asset_id,
                    name=normalize_model_name(raw.get("name")),
                    bytes=int(raw.get("bytes") or 0),
                    created_at=float(raw.get("createdAt") or 0),
                    builtin=bool(raw.get("builtin")),
                )
        except (OSError, ValueError, TypeError):  # fmt: skip
            # 索引坏了不该让整个功能 500：退化成「空库 + 保留磁盘文件」，用户能重新上传。
            logger.warning("装饰模型索引无法解析，按空库继续：%s", self.index_path)
            records = {}
        self._index_cache = records
        self._index_mtime = stat.st_mtime
        return records

    def _write_index(self, records: dict[str, ModelRecord]) -> None:
        self.ensure_dirs()
        payload = {
            "version": 1,
            "models": [record.as_payload() for record in sorted(records.values(), key=lambda r: r.created_at)],
        }
        temporary = self.index_path.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(temporary, 0o600)
        except OSError:  # pragma: no cover
            logger.debug("收紧索引文件权限失败：%s", temporary, exc_info=True)
        os.replace(temporary, self.index_path)
        self._index_cache = dict(records)
        try:
            self._index_mtime = self.index_path.stat().st_mtime
        except OSError:  # pragma: no cover
            logger.debug("读取索引 mtime 失败，下一轮将强制重载：%s", self.index_path, exc_info=True)
            self._index_mtime = -1.0

    # ── 查询
    def list_models(self) -> list[ModelRecord]:
        with self.mutation_lock:
            records = self._load_index()
        # 只返回文件真实存在的条目：手工删掉文件后列表不应还挂着幽灵项。
        alive = [record for record in records.values() if self.model_path(record.asset_id).exists()]
        alive.sort(key=lambda record: record.created_at, reverse=True)
        return alive

    def total_bytes(self) -> int:
        return sum(record.bytes for record in self.list_models())

    def retired_bytes(self) -> int:
        """墓碑占用的磁盘（这些字节不进库配额，但真占着盘）。"""
        total = 0
        for candidate in self.root.glob(f"{DELETED_PREFIX}*{MODEL_SUFFIX}"):
            try:
                total += candidate.stat().st_size
            except OSError:  # pragma: no cover - 竞态删除
                continue
        return total

    def get(self, asset_id: str) -> ModelRecord | None:
        if not MODEL_UUID.match(asset_id):
            return None
        with self.mutation_lock:
            record = self._load_index().get(asset_id)
        if record is None:
            return None
        return record if self.model_path(asset_id).exists() else None

    def exists(self, asset_id: str) -> bool:
        return self.get(asset_id) is not None

    def is_retired(self, asset_id: str) -> bool:
        """是否「被删除过」（墓碑存在）。用来区分「从未存在」与「刚被删」。"""
        return MODEL_UUID.match(asset_id) is not None and self.tombstone_path(asset_id).exists()

    def read_model_bytes(self, asset_id: str) -> bytes:
        """读取模型字节。用于 3D 舞台按场景引用下发。"""
        record = self.get(asset_id)
        if record is None:
            raise BusinessException(ErrorCode.NOT_FOUND, api_error("STUDIO3D_MODEL_NOT_FOUND"), 404)
        try:
            return self.model_path(asset_id).read_bytes()
        except OSError as error:  # pragma: no cover - 磁盘异常
            raise BusinessException(ErrorCode.NOT_FOUND, api_error("STUDIO3D_MODEL_NOT_FOUND"), 404) from error

    # ── 写入
    def store(self, asset_id: str, name: str, payload: bytes) -> ModelRecord:
        """落盘一个新模型。调用方已完成结构校验（见 :mod:`model_glb`）。"""
        if not MODEL_UUID.match(asset_id):
            raise model_error("模型 id 格式无效。")
        if len(payload) > MAX_MODEL_BYTES:
            raise model_too_large_error(MAX_MODEL_BYTES)
        with self.mutation_lock:
            records = self._load_index()
            if asset_id in records and self.model_path(asset_id).exists():
                raise BusinessException(ErrorCode.CONFLICT, "模型 id 已存在，请重试上传。", 409)
            if len(records) >= MAX_LIBRARY_MODELS:
                raise BusinessException(ErrorCode.CONFLICT, "装饰模型数量已达上限，请先删除不用的模型。", 409)
            # 配额按「存活 + 墓碑」一起算：墓碑同样占着磁盘，只算存活会让「上传→删除→再上传」这条路径把磁盘推到配额的数倍（墓碑保留 7 天）。超额时先回收一次过期墓碑再判：用户删掉旧模型后应立即有上传空间，而不是被迫等 7 天后的周期清理（那把「删除」变成了假动作）。
            if self.total_bytes() + self.retired_bytes() + len(payload) > MAX_LIBRARY_BYTES:
                freed = self.purge_retired()
                if freed:
                    logger.info("上传前回收墓碑 %d 字节以腾出配额", freed)
            if self.total_bytes() + self.retired_bytes() + len(payload) > MAX_LIBRARY_BYTES:
                raise BusinessException(ErrorCode.CONFLICT, "装饰模型总大小已达上限，请先删除不用的模型。", 409)
            self.ensure_dirs()
            # 上传态文件：先写临时名，落盘成功后再原子改名，避免「半个 GLB」被读到。
            temporary = self.root / f"{TMP_PREFIX}{asset_id}"
            temporary.write_bytes(payload)
            try:
                os.chmod(temporary, 0o600)
            except OSError:  # pragma: no cover
                logger.debug("收紧模型文件权限失败：%s", temporary, exc_info=True)
            os.replace(temporary, self.model_path(asset_id))
            record = ModelRecord(
                asset_id=asset_id,
                name=normalize_model_name(name),
                bytes=len(payload),
                created_at=time.time(),
            )
            records[asset_id] = record
            self._write_index(records)
            return record

    def remove(self, asset_id: str) -> bool:
        """删除模型：移成墓碑。返回是否真的删掉（不存在时 ``False``）。"""
        if not MODEL_UUID.match(asset_id):
            return False
        with self.mutation_lock:
            records = self._load_index()
            path = self.model_path(asset_id)
            if not path.exists():
                records.pop(asset_id, None)
                return False
            tombstone = self.tombstone_path(asset_id)
            try:
                if tombstone.exists():
                    tombstone.unlink()
                os.replace(path, tombstone)
            except OSError as error:  # pragma: no cover
                raise BusinessException(ErrorCode.DB_ERROR, "装饰模型删除失败，请稍后重试。", 500) from error
            records.pop(asset_id, None)
            self._write_index(records)
            return True

    def rename(self, asset_id: str, name: str) -> ModelRecord:
        with self.mutation_lock:
            records = self._load_index()
            record = records.get(asset_id)
            if record is None or not self.model_path(asset_id).exists():
                raise BusinessException(ErrorCode.NOT_FOUND, api_error("STUDIO3D_MODEL_NOT_FOUND"), 404)
            updated = ModelRecord(
                asset_id=record.asset_id,
                name=normalize_model_name(name),
                bytes=record.bytes,
                created_at=record.created_at,
                builtin=record.builtin,
            )
            records[asset_id] = updated
            self._write_index(records)
            return updated

    # ── 恢复
    def recover(self) -> dict[str, int]:
        """启动自愈：补目录、清临时文件、把「索引里有但文件丢了」的条目摘掉。

        刻意**不**自动复活墓碑：用户删了就是删了，自动恢复会让「删除」看起来没生效。
        返回统计供启动日志使用。
        """
        stats = {"temporary": 0, "missing": 0, "orphan": 0, "retired": 0}
        self.ensure_dirs()
        with self.mutation_lock:
            for candidate in self.root.glob(f"{TMP_PREFIX}*"):
                try:
                    candidate.unlink()
                    stats["temporary"] += 1
                except OSError:  # pragma: no cover
                    logger.warning("清理上传残留失败，下次启动再试：%s", candidate, exc_info=True)
                    continue
            records = self._load_index()
            changed = False
            for asset_id in list(records):
                if not self.model_path(asset_id).exists():
                    records.pop(asset_id, None)
                    stats["missing"] += 1
                    changed = True
            # 磁盘上有、索引里没有的 GLB：补登记（备份还原只拷文件时也能自愈）。
            for candidate in self.root.glob(f"*{MODEL_SUFFIX}"):
                name = candidate.name
                if name.startswith((DELETED_PREFIX, TMP_PREFIX)):
                    continue
                stem = candidate.stem
                if not MODEL_UUID.match(stem) or stem in records:
                    continue
                try:
                    size = candidate.stat().st_size
                except OSError:  # pragma: no cover
                    logger.warning("补登记模型时读取大小失败，跳过：%s", candidate, exc_info=True)
                    continue
                records[stem] = ModelRecord(asset_id=stem, name="自定义", bytes=size)
                stats["orphan"] += 1
                changed = True
            if changed:
                self._write_index(records)
        # 墓碑回收放在锁外：purge 自己会取 mutation_lock，且这里不再需要索引一致性。
        stats["retired"] = self.purge_retired()
        return stats

    # ── 墓碑回收
    def purge_retired(self, max_age_seconds: float = TOMBSTONE_TTL_SECONDS) -> int:
        """回收超过保留期的墓碑文件，返回释放的字节数。

        年龄按 **ctime** 判断：``remove()`` 用的是 ``os.replace``，同一 inode 改名会把
        ctime 刷成「删除时刻」，而 mtime 保留上传时刻（可能是一年前）—— 按 mtime 判断
        会让「刚删掉的老模型」当场被回收，草稿窗口直接失效。

        安全性：墓碑一旦被回收，``is_retired()`` 就返回 ``False``，「刚删掉」会退化成
        「从未存在」。这只会让保存时的提示语从「该模型已被删除」变成「该模型不存在」，
        不会让数据变得可用或不可用 —— 两者都是拒绝保存，用户操作路径相同。
        因此这里宁可回收，也不留一堆谁也看不见的字节。
        """
        removed = 0
        try:
            candidates = list(self.root.glob(f"{DELETED_PREFIX}*{MODEL_SUFFIX}"))
        except OSError:  # pragma: no cover - 目录不可读
            logger.debug("枚举墓碑失败，跳过本轮回收：%s", self.root, exc_info=True)
            return 0
        if not candidates:
            return 0
        now = time.time()
        with self.mutation_lock:
            for candidate in candidates:
                try:
                    # 用 st_ctime 而不是 st_mtime：``remove()`` 的 ``os.replace`` 会保留原文件的 mtime（可能是一年前上传的），按 mtime 判断会让「刚删的老模型」当场就被回收，草稿窗口直接失效。
                    age = now - candidate.stat().st_ctime
                    if age < max_age_seconds:
                        continue
                    size = candidate.stat().st_size
                    candidate.unlink()
                    removed += size
                except OSError:  # pragma: no cover - 磁盘异常
                    logger.warning("回收墓碑失败，下次再试：%s", candidate, exc_info=True)
                    continue
        if removed:
            logger.info("装饰模型库回收墓碑 %d 字节（保留期 %.0f 天）", removed, max_age_seconds / 86400)
        return removed

    # ── 场景引用
    def missing_scene_models(self, scene_ids: set[str]) -> list[str]:
        """场景引用里「已删除」的模型 id 列表（保存前核对用）。"""
        return sorted(asset_id for asset_id in scene_ids if MODEL_UUID.match(asset_id) and not self.exists(asset_id))


def _validate_restored_flat_models(
    root: Path,
    references: set[str],
) -> set[str]:
    """校验 HomeOS 扁平模型库（``library.json`` + ``<id>.glb``），返回索引中的模型 id。"""
    import hashlib

    from .model_glb import validate_glb
    from ...platform.core.http.errors import BusinessException

    if not root.exists():
        if references:
            raise ValueError(f"备份缺少引用的装饰模型：{'、'.join(sorted(references))}。")
        return set()
    if not root.is_dir():
        raise ValueError("备份中的装饰模型目录无效。")

    alive_files: dict[str, Path] = {}
    for entry in sorted(root.iterdir()):
        name = entry.name
        if entry.is_symlink() or not entry.is_file():
            raise ValueError(f"备份中的装饰模型目录包含无效条目：{name}。")
        if name == INDEX_NAME:
            continue
        if name.startswith(TMP_PREFIX):
            raise ValueError(f"备份中的装饰模型包含未完成的上传文件：{name}。")
        if name.startswith(DELETED_PREFIX) and name.endswith(MODEL_SUFFIX):
            stem = name[len(DELETED_PREFIX) : -len(MODEL_SUFFIX)]
            if not MODEL_UUID.fullmatch(stem):
                raise ValueError(f"备份中的装饰模型墓碑名称无效：{name}。")
            continue
        if name.endswith(MODEL_SUFFIX) and MODEL_UUID.fullmatch(name[: -len(MODEL_SUFFIX)]):
            alive_files[name[: -len(MODEL_SUFFIX)]] = entry
            continue
        raise ValueError(f"备份中的装饰模型目录包含无法识别的文件：{name}。")

    records: dict[str, dict] = {}
    index_path = root / INDEX_NAME
    if index_path.exists():
        if index_path.is_symlink() or not index_path.is_file():
            raise ValueError("备份中的装饰模型索引无效。")
        try:
            payload = json.loads(index_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise ValueError("备份中的装饰模型索引无法解析。") from error
        items = payload.get("models") if isinstance(payload, dict) else None
        if not isinstance(items, list):
            raise ValueError("备份中的装饰模型索引无效。")
        for raw in items:
            if not isinstance(raw, dict):
                raise ValueError("备份中的装饰模型索引条目无效。")
            asset_id = raw.get("assetId")
            if not isinstance(asset_id, str) or not MODEL_UUID.fullmatch(asset_id):
                raise ValueError("备份中的装饰模型编号无效。")
            if asset_id in records:
                raise ValueError(f"备份中的装饰模型编号重复：{asset_id}。")
            size = raw.get("bytes")
            if isinstance(size, bool) or not isinstance(size, int) or size < 0:
                raise ValueError(f"备份中的装饰模型大小记录无效：{asset_id}。")
            name_value = raw.get("name")
            if name_value is not None and not isinstance(name_value, str):
                raise ValueError(f"备份中的装饰模型名称无效：{asset_id}。")
            created_at = raw.get("createdAt", 0)
            if (
                isinstance(created_at, bool)
                or not isinstance(created_at, (int, float))
                or not math.isfinite(float(created_at))
            ):
                raise ValueError(f"备份中的装饰模型时间无效：{asset_id}。")
            records[asset_id] = raw
    elif alive_files or references:
        raise ValueError("备份缺少装饰模型索引。")

    if len(records) > MAX_LIBRARY_MODELS:
        raise ValueError(f"备份中的装饰模型数量超过上限（{MAX_LIBRARY_MODELS}）。")
    if len(alive_files) > MAX_LIBRARY_MODELS:
        raise ValueError(f"备份中的装饰模型数量超过上限（{MAX_LIBRARY_MODELS}）。")
    for asset_id in alive_files:
        if asset_id not in records:
            raise ValueError(f"备份中的装饰模型索引缺少记录：{asset_id}。")

    total_bytes = 0
    for asset_id, raw in records.items():
        path = alive_files.get(asset_id)
        if path is None:
            raise ValueError(f"备份缺少装饰模型文件：{asset_id}。")
        try:
            data = path.read_bytes()
        except OSError as error:
            raise ValueError(f"无法读取备份中的装饰模型：{asset_id}。") from error
        if len(data) > MAX_MODEL_BYTES:
            raise ValueError(f"备份中的装饰模型超过单个文件上限：{asset_id}。")
        if len(data) != int(raw.get("bytes") or 0):
            raise ValueError(f"备份中的装饰模型大小与索引不一致：{asset_id}。")
        total_bytes += len(data)
        if total_bytes > MAX_LIBRARY_BYTES:
            raise ValueError(f"备份中的装饰模型总大小超过模型库上限（{MAX_LIBRARY_BYTES // (1024 * 1024)} MiB）。")
        try:
            summary = validate_glb(data, max_bytes=MAX_MODEL_BYTES)
        except BusinessException as error:
            raise ValueError(f"备份中的装饰模型校验失败：{asset_id}（{error}）。") from error
        if "sha256" in raw:
            digest = hashlib.sha256(data).hexdigest()
            if str(raw.get("sha256") or "") != digest:
                raise ValueError(f"备份中的装饰模型摘要不一致：{asset_id}。")
        for field, actual in (("triangles", summary.triangles), ("images", summary.images)):
            if field in raw and (isinstance(raw[field], bool) or raw[field] != actual):
                raise ValueError(f"备份中的装饰模型 {field} 统计不一致：{asset_id}。")

    missing = sorted(references - set(records))
    if missing:
        raise ValueError(f"备份缺少引用的装饰模型：{'、'.join(missing)}。")
    return set(records)


def _validate_restored_nested_models(
    root: Path,
    references: set[str],
) -> set[str]:
    """校验上游目录式模型库（``<id>/metadata.json`` + ``model.glb``）以兼容旧备份。"""
    import hashlib

    from .model_glb import validate_glb
    from ...platform.core.http.errors import BusinessException

    if not root.exists():
        if references:
            raise ValueError(f"备份缺少引用的装饰模型：{'、'.join(sorted(references))}。")
        return set()
    if not root.is_dir():
        raise ValueError("备份中的装饰模型目录无效。")
    records: dict[str, dict] = {}
    total_bytes = 0
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or entry.is_symlink():
            raise ValueError(f"备份中的装饰模型目录包含无效条目：{entry.name}。")
        asset_id = entry.name
        if not MODEL_UUID.fullmatch(asset_id):
            raise ValueError(f"备份中的装饰模型编号无效：{asset_id}。")
        if asset_id in records:
            raise ValueError(f"备份中的装饰模型编号重复：{asset_id}。")
        meta_path = entry / "metadata.json"
        glb_path = entry / "model.glb"
        if not meta_path.is_file() or meta_path.is_symlink() or not glb_path.is_file() or glb_path.is_symlink():
            raise ValueError(f"备份中的装饰模型不完整：{asset_id}。")
        try:
            raw = json.loads(meta_path.read_text(encoding="utf-8"))
            data = glb_path.read_bytes()
        except (OSError, ValueError) as error:
            raise ValueError(f"无法读取备份中的装饰模型：{asset_id}。") from error
        if not isinstance(raw, dict):
            raise ValueError(f"备份中的装饰模型元数据无效：{asset_id}。")
        if len(data) > MAX_MODEL_BYTES:
            raise ValueError(f"备份中的装饰模型超过单个文件上限：{asset_id}。")
        declared_size = raw.get("bytes", raw.get("size"))
        if declared_size is not None and declared_size != len(data):
            raise ValueError(f"备份中的装饰模型大小与元数据不一致：{asset_id}。")
        total_bytes += len(data)
        if total_bytes > MAX_LIBRARY_BYTES:
            raise ValueError(f"备份中的装饰模型总大小超过模型库上限（{MAX_LIBRARY_BYTES // (1024 * 1024)} MiB）。")
        try:
            summary = validate_glb(data, max_bytes=MAX_MODEL_BYTES)
        except BusinessException as error:
            raise ValueError(f"备份中的装饰模型校验失败：{asset_id}（{error}）。") from error
        if "sha256" in raw:
            if str(raw.get("sha256") or "") != hashlib.sha256(data).hexdigest():
                raise ValueError(f"备份中的装饰模型摘要不一致：{asset_id}。")
        for field, actual in (("triangles", summary.triangles), ("images", summary.images)):
            if field in raw and (isinstance(raw[field], bool) or raw[field] != actual):
                raise ValueError(f"备份中的装饰模型 {field} 统计不一致：{asset_id}。")
        records[asset_id] = raw
    if len(records) > MAX_LIBRARY_MODELS:
        raise ValueError(f"备份中的装饰模型数量超过上限（{MAX_LIBRARY_MODELS}）。")
    missing = sorted(references - set(records))
    if missing:
        raise ValueError(f"备份缺少引用的装饰模型：{'、'.join(missing)}。")
    return set(records)


def validate_restored_models(staging: Path, references: set[str] | None = None) -> None:
    """恢复前校验暂存目录里的装饰模型库，失败抛 ``ValueError``。

    HomeOS 的实际布局是 ``modules/interaction3d/models/library.json + <id>.glb``；
    同时兼容上游目录式布局 ``studio3d/models/<id>/{metadata.json,model.glb}``。
    校验：索引/元数据可解析且完整、文件存在与大小一致、数量与总大小在配额内、
    被引用的模型都存在、每个 GLB 都能通过 :func:`validate_glb` 结构校验；
    若索引/元数据里携带 ``sha256`` / ``triangles`` / ``images`` 统计则一并核对。
    """
    refs = {str(item) for item in (references or set()) if item}
    flat_root = Path(staging) / "modules" / "interaction3d" / "models"
    nested_root = Path(staging) / "studio3d" / "models"
    available: set[str] = set()
    if flat_root.exists():
        available.update(_validate_restored_flat_models(flat_root, set()))
    if nested_root.exists():
        available.update(_validate_restored_nested_models(nested_root, set()))
    missing = sorted(refs - available)
    if missing:
        raise ValueError(f"备份缺少引用的装饰模型：{'、'.join(missing)}。")


__all__ = [
    "MODEL_CONTENT_TYPE",
    "ModelLibrary",
    "ModelRecord",
    "validate_restored_models",
]
