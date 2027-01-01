"""素材（图片）的目录、上传与读取接口。"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import stat
import threading
import time
import warnings
from pathlib import Path
from threading import RLock
from urllib.parse import quote, unquote
from uuid import uuid4
from xml.etree import ElementTree

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from ....platform.security.xml_safe import safe_fromstring

logger = logging.getLogger("homeos.api.assets")


# Pillow 延迟导入，避免热路径 import 成本（约 23 ms）。注意：`Image` / `UnidentifiedImageError` 不是模块级名字，使用处必须局部绑定。
def _load_pillow():
    """导入 Pillow 并注册 HEIF 解码器；返回 ``(Image, UnidentifiedImageError)``。"""
    from PIL import Image, UnidentifiedImageError

    try:
        from pillow_heif import register_heif_opener

        register_heif_opener()
    except Exception:  # HEIF 解码器是可选依赖：装不上只失去 HEIC 支持，其余图片照常
        # 装不上不影响启动，但「iPhone 拍的 HEIC 上传后打不开」需要一条可查的线索。
        logger.info('pillow-heif 不可用，HEIC/HEIF 图片将无法解码', exc_info=True)
    return Image, UnidentifiedImageError

from shared_py.http.http_cache import make_etag, not_modified, request_etag_matches, set_private_revalidate

from ..interaction3d.studio_draft_scene import read_current_studio_draft
from ..studio3d.projects.schema import Project
from ...dashboard.panel.asset_refs import saved_project_documents, studio_asset_ids
from ...license import features as feature_codes
from ...settings.ui_config.global_popups import global_popups
from ....dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    authenticated_short_lived_viewer,
    licensed_viewer,
    require_license_feature,
    require_viewer_asset,
    require_viewer_user_asset,
    viewer_user_asset_ids,
)
from ....platform.filesystem.fonts import FontStore
from ....platform.http.asset_paths import (
    UPLOAD_CONTENT_TYPES,
    UPLOAD_IMAGE_SUFFIXES,
    svg_reference_is_safe,
    user_asset_file,
)
from ....platform.http.diagnostics import ResourceHTTPError
from ....platform.http.display_images import parse_display_request, supports_display_derivative
from ....platform.http.upload_stream import spool_upload
from ....platform.runtime.async_work import durable_work
from ....platform.runtime.atomic_write import (
    PRIVATE_DIR_MODE,
    atomic_write_text,
    ensure_private_dir,
    restrict_private_file,
)

router = APIRouter(prefix = '/assets', tags = [
    'assets'])
SUPPORTED_IMAGE_SUFFIXES = {
    '.gif',
    '.jpg',
    '.png',
    '.svg',
    '.jpeg',
    '.webp',
    '.bmp',
    '.tif',
    '.tiff',
    '.ico',
    '.avif',
    '.heic',
    '.heif'}
NORMALIZE_UPLOAD_SUFFIXES = {
    '.gif',
    '.bmp',
    '.tif',
    '.tiff',
    '.ico',
    '.avif',
    '.heic',
    '.heif'}
MAX_UPLOAD_PIXELS = 10000000
MAX_UPLOAD_DIMENSION = 8192
#: 内置素材目录的重扫间隔（秒）：优先依赖显式 ``reload_builtin()`` 失效；定时兜底只用于
#: 部署方在运行期绕过 API 增删 ``built_in_assets_dir`` 文件的场景，避免展示端 60 秒轮询每次都触发全量重扫。
BUILTIN_REFRESH_TTL_SECONDS = 300.0
#: 展示端素材复核版本的单槽缓存 TTL（秒）：API 内的素材变更经 ``_touch_user_revision`` 立即失效；
#: 与展示端 60 秒轮询节奏对齐，绕过 API 的磁盘变更最多滞后这个 TTL 被感知。
DISPLAY_REVIEW_TTL_SECONDS = 60.0
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_UPLOAD_SVG_BYTES = 5000000
#: 用户素材库总量上限（2 GiB，家用设备 eMMC 通常只有 32 GB）。
MAX_USER_ASSET_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
#: 用户素材库文件数上限（防止「大量小文件」拖慢目录扫描与备份）。
MAX_USER_ASSET_COUNT = 2000


def user_asset_usage(root: Path) -> tuple[int, int]:
    """当前素材库占用：(总字节, 文件数)。"""
    total = 0
    count = 0
    try:
        directories = list(root.iterdir())
    except OSError:  # pragma: no cover - 目录不可读时按空库处理
        return 0, 0
    for directory in directories:
        if not directory.is_dir():
            continue
        try:
            for entry in directory.iterdir():
                try:
                    if entry.is_file():
                        total += entry.stat().st_size
                        count += 1
                except OSError:  # pragma: no cover - 竞态删除
                    continue
        except OSError:  # pragma: no cover - 竞态删除
            continue
    return total, count
MAX_UPLOAD_SVG_ELEMENTS = 20000
EFFECT_VARIANT_PADDING = 2
EFFECT_VARIANT_MAX_AREA_RATIO = 0.98
SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink'
SVG_LENGTH = re.compile('^\\s*([+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)\\s*(px|pt|pc|mm|cm|in)?\\s*$', re.IGNORECASE)
SVG_URL = re.compile('url\\(\\s*([\'\\"]?)(.*?)\\1\\s*\\)', re.IGNORECASE)
SVG_UNSAFE_STYLE = re.compile('(?:@import|expression\\s*\\(|javascript\\s*:|-moz-binding)', re.IGNORECASE)
SVG_UNSAFE_REFERENCE = re.compile('(?:javascript|vbscript)\\s*:|data\\s*:\\s*text/html', re.IGNORECASE)
SVG_BLOCKED_ELEMENTS = {
    'set',
    'audio',
    'embed',
    'video',
    'canvas',
    'iframe',
    'object',
    'script',
    'animate',
    'discard',
    'animatemotion',
    'foreignobject',
    'animatetransform'}
SVG_LENGTH_FACTORS = {
    '': 1,
    'px': 1,
    'pt': 1.33333,
    'pc': 16,
    'mm': 3.77953,
    'cm': 37.7953,
    'in': 96 }
ElementTree.register_namespace('', SVG_NAMESPACE)
ElementTree.register_namespace('xlink', XLINK_NAMESPACE)

def user_asset_payload(root: Path, asset_id: str, path: Path, dimensions: tuple[int, int] | None = None) -> dict:
    stat = path.stat()
    mtime_ns = stat.st_mtime_ns
    version = f'{mtime_ns:x}-{stat.st_size:x}'
    body = {
        'assetId': f'user:{asset_id}',
        'name': path.name,
        'relativePath': f'{asset_id}/{path.name}',
        'folder': '我的图片',
        'source': 'user',
        'size': stat.st_size,
        'version': version,
        'url': f'/api/v1/assets/user/{asset_id}' }
    if dimensions:
        (body['width'], body['height']) = dimensions
    return body


#: 效果派生图缓存修剪：超时（7 天）、总量（512 MiB）、文件数（512）与每次批量上限。
EFFECT_VARIANT_TTL_SECONDS = 7 * 24 * 3600
EFFECT_VARIANT_MAX_BYTES = 512 * 1024 * 1024
EFFECT_VARIANT_MAX_FILES = 512
EFFECT_VARIANT_PRUNE_BATCH = 64
_EFFECT_VARIANT_PRUNE_INTERVAL = 300.0
_last_effect_variant_prune = 0.0


def prune_effect_variants(cache_root: Path, *, now: float | None = None) -> int:
    """按 TTL / 总字节 / 文件数 / 批量修剪派生图缓存，返回删除数量。"""
    if not cache_root.is_dir():
        return 0
    current = time.time() if now is None else now
    entries: list[tuple[float, int, Path]] = []
    for entry in cache_root.iterdir():
        try:
            info = entry.lstat()
        except OSError:
            continue
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
            continue
        entries.append((info.st_mtime, info.st_size, entry))
    removed: list[Path] = []
    alive: list[tuple[float, int, Path]] = []
    for mtime, size, path in entries:
        if current - mtime > EFFECT_VARIANT_TTL_SECONDS:
            removed.append(path)
        else:
            alive.append((mtime, size, path))
    alive.sort(key=lambda item: item[0])
    total_bytes = sum(item[1] for item in alive)
    while len(alive) > EFFECT_VARIANT_MAX_FILES or total_bytes > EFFECT_VARIANT_MAX_BYTES:
        if len(removed) >= EFFECT_VARIANT_PRUNE_BATCH:
            break
        _mtime, size, path = alive.pop(0)
        total_bytes -= size
        removed.append(path)
    for path in removed:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
        if path.suffix == '.png':
            try:
                path.with_suffix('.json').unlink(missing_ok=True)
            except OSError:
                pass
    return len(removed)


def effect_variant_payload(path: Path, full_asset_id: str, version: str, cache_root: Path) -> tuple[dict, Path] | None:
    '生成仅供运行时渲染器使用的非破坏性 alpha 裁剪 PNG。'
    if path.suffix.lower() not in {'.png', '.webp'}:
        return None
    cache_key = hashlib.sha256(f'{full_asset_id}\x00{version}'.encode()).hexdigest()
    variant_path = cache_root / f'{cache_key}.png'
    metadata_path = cache_root / f'{cache_key}.json'
    if variant_path.is_file() and metadata_path.is_file():
        try:
            metadata = json.loads(metadata_path.read_text(encoding = 'utf-8'))
            original_width = int(metadata['originalWidth'])
            original_height = int(metadata['originalHeight'])
            left = int(metadata['cropX'])
            top = int(metadata['cropY'])
            crop_width = int(metadata['width'])
            crop_height = int(metadata['height'])
            if not (original_width > 0 and original_height > 0 and left >= 0 and top >= 0 and crop_width > 0 and crop_height > 0 and left + crop_width <= original_width and top + crop_height <= original_height):
                raise ValueError('invalid effect variant metadata')
            metadata['url'] = f'/api/v1/assets/effect-variant?assetId={quote(full_asset_id, safe = "")}'
            return (metadata, variant_path)
        except (KeyError, TypeError, ValueError, json.JSONDecodeError, OSError):
            # 元数据坏了回退按原图裁切，留 debug 便于排查格式漂移。
            logger.debug('裁切元数据不可用，回退按原图计算: %s', metadata_path, exc_info=True)
    Image, UnidentifiedImageError = _load_pillow()
    try:
        with Image.open(path) as source:
            if getattr(source, 'is_animated', False):
                return None
            rgba = source.convert('RGBA')
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError):
        return None
    (original_width, original_height) = rgba.size
    alpha_bounds = rgba.getchannel('A').getbbox()
    if not alpha_bounds:
        return None
    (left, top, right, bottom) = alpha_bounds
    left = max(0, left - EFFECT_VARIANT_PADDING)
    top = max(0, top - EFFECT_VARIANT_PADDING)
    right = min(original_width, right + EFFECT_VARIANT_PADDING)
    bottom = min(original_height, bottom + EFFECT_VARIANT_PADDING)
    crop_width = right - left
    crop_height = bottom - top
    if crop_width <= 0 or crop_height <= 0:
        return None
    if crop_width * crop_height >= original_width * original_height * EFFECT_VARIANT_MAX_AREA_RATIO:
        return None
    if not variant_path.is_file():
        cache_root.mkdir(parents = True, exist_ok = True, mode = PRIVATE_DIR_MODE)
        temporary_path = cache_root / f'.{cache_key}.{uuid4().hex}.tmp'
        try:
            rgba.crop((left, top, right, bottom)).save(temporary_path, format = 'PNG', optimize = True)
            restrict_private_file(temporary_path)
            temporary_path.replace(variant_path)
        finally:
            if temporary_path.exists():
                temporary_path.unlink()
    metadata = {
        'originalWidth': original_width,
        'originalHeight': original_height,
        'cropX': left,
        'cropY': top,
        'width': crop_width,
        'height': crop_height }
    cache_root.mkdir(parents = True, exist_ok = True, mode = PRIVATE_DIR_MODE)
    atomic_write_text(
        metadata_path,
        json.dumps(metadata, ensure_ascii = False, separators = (',', ':')),
    )
    body = {
        'url': f'/api/v1/assets/effect-variant?assetId={quote(full_asset_id, safe = "")}',
        **metadata }
    return (body, variant_path)

def studio3d_export_metadata(folder: Path) -> tuple[dict[str, str], dict[str, int]]:
    manifest_path = folder / 'lights.json'
    if not manifest_path.is_file():
        return ({ }, { })
    try:
        manifest = json.loads(manifest_path.read_text(encoding = 'utf-8'))
        roles = { }
        for key, role in (('floorPlanImage', 'floor-plan'), ('backgroundImage', 'background'), ('baseImage', 'background-with-plan')):
            filename = manifest.get(key)
            if not isinstance(filename, str):
                continue
            if not filename:
                continue
            roles[filename] = role
        for key, role in (('televisionOnImages', 'television'), ('vehicleChargingImages', 'vehicle')):
            for filename in manifest.get(key) or []:
                if not isinstance(filename, str):
                    continue
                if not filename:
                    continue
                roles[filename] = role
        order = {filename: index for index, filename in enumerate(manifest.get('exportedFiles') or []) if isinstance(filename, str) and filename}
    except (OSError, json.JSONDecodeError):
        return ({ }, { })
    return (roles, order)

def studio3d_export_payload(folder_name: str, path: Path, role: str = '', export_order: int | None = None) -> dict:
    stat = path.stat()
    mtime_ns = stat.st_mtime_ns
    version = f'{mtime_ns:x}-{stat.st_size:x}'
    body = {
        'assetId': f'studio3d:{folder_name}/{path.name}',
        'name': path.name,
        'relativePath': f'exports/{folder_name}/{path.name}',
        'folder': folder_name,
        'source': 'studio3d-export',
        'size': stat.st_size,
        'version': version,
        'url': f'/api/v1/assets/studio3d-export/{quote(folder_name, safe = "")}/{quote(path.name, safe = "")}' }
    if role:
        body['exportRole'] = role
    if export_order is not None:
        body['exportOrder'] = export_order
    return body

def user_asset_sort_key(asset: dict) -> tuple[str, int, int, str]:
    name = str(asset.get('name', ''))
    base_name = Path(name).stem
    studio3d_role_order = {
        'television': 0,
        'vehicle': 1,
        'floor-plan': 2,
        'background': 3,
        'background-with-plan': 4 }
    if '电视' in base_name:
        fallback_role = 'television'
    elif '汽车' in base_name or '车辆' in base_name:
        fallback_role = 'vehicle'
    elif base_name == '00户型图':
        fallback_role = 'floor-plan'
    elif base_name == '00底图':
        fallback_role = 'background'
    elif base_name == '00底图带户型':
        fallback_role = 'background-with-plan'
    else:
        fallback_role = ''
    role = str(asset.get('exportRole') or fallback_role)
    priority = studio3d_role_order.get(role, 5) if asset.get('source') == 'studio3d-export' else 5
    export_order = asset.get('exportOrder')
    user_order = export_order if isinstance(export_order, int) else 1000000
    return (str(asset.get('folder', '')).casefold(), priority, user_order, name.casefold())

def studio3d_export_file(root: Path, folder_name: str, filename: str) -> Path | None:
    if not folder_name or folder_name in {'.', '..'} or Path(folder_name).name != folder_name or folder_name.startswith('.') or not filename or filename in {'.', '..'} or Path(filename).name != filename or filename.startswith('.') or Path(filename).suffix.lower() not in {'.png', '.webp'}:
        return None
    if root.is_symlink():
        return None
    raw_folder = root / folder_name
    raw_path = raw_folder / filename
    if raw_folder.is_symlink() or raw_path.is_symlink():
        return None
    folder = raw_folder.resolve()
    path = raw_path.resolve()
    if not (folder.is_relative_to(root) and path.is_relative_to(folder) and path.is_file()):
        return None
    return path

def xml_local_name(value: str) -> str:
    return value.rsplit('}', 1)[-1].lower()

def svg_style_is_safe(value: str) -> bool:
    if SVG_UNSAFE_STYLE.search(value):
        return False
    return all(svg_reference_is_safe(match.group(2)) for match in SVG_URL.finditer(value))

def parse_svg_length(value: str | None) -> float | None:
    if not value:
        return None
    match = SVG_LENGTH.fullmatch(value)
    if match is None:
        return None
    number = float(match.group(1))
    if not math.isfinite(number) or number <= 0:
        return None
    return number * SVG_LENGTH_FACTORS[(match.group(2) or '').lower()]

def svg_dimensions(root: ElementTree.Element) -> tuple[int, int]:
    view_box = None
    raw_view_box = root.attrib.get('viewBox') or root.attrib.get('viewbox')
    if raw_view_box:
        try:
            parts = [float(part) for part in re.split('[\\s,]+', raw_view_box.strip()) if part]
        except ValueError:
            parts = []
        if len(parts) == 4 and all(math.isfinite(part) for part in parts) and parts[2] > 0 and parts[3] > 0:
            view_box = (parts[2], parts[3])
    width = parse_svg_length(root.attrib.get('width'))
    height = parse_svg_length(root.attrib.get('height'))
    if width is None and height is not None and view_box:
        width = height * view_box[0] / view_box[1]
    elif height is None and width is not None and view_box:
        height = width * view_box[1] / view_box[0]
    elif width is None and height is None and view_box:
        (width, height) = view_box
    if width is None or height is None:
        (width, height) = (300, 150)
    dimensions = (max(1, round(width)), max(1, round(height)))
    if dimensions[0] > MAX_UPLOAD_DIMENSION or dimensions[1] > MAX_UPLOAD_DIMENSION or dimensions[0] * dimensions[1] > MAX_UPLOAD_PIXELS:
        raise ValueError('图片像素尺寸过大，请压缩后重试。')
    return dimensions

def validate_and_sanitize_uploaded_svg(path: Path) -> tuple[int, int]:
    if path.stat().st_size > MAX_UPLOAD_SVG_BYTES:
        raise ValueError('SVG 文件过大，请精简后重试。')
    source = path.read_bytes()
    lowered = source.lower()
    if b'<!doctype' in lowered or b'<!entity' in lowered:
        raise ValueError('SVG 不允许包含文档类型或实体声明。')
    # DOCTYPE / ENTITY 已在上方拦截；safe_fromstring 兜底防 XXE。
    try:
        root = safe_fromstring(source)
    except ElementTree.ParseError as error:
        raise ValueError('SVG 文件已损坏或无法解析。') from error
    if xml_local_name(root.tag) != 'svg':
        raise ValueError('图片内容与文件扩展名不一致。')
    elements = list(root.iter())
    if len(elements) > MAX_UPLOAD_SVG_ELEMENTS:
        raise ValueError('SVG 元素数量过多，请精简后重试。')
    for parent in elements:
        for child in list(parent):
            namespace = child.tag[1:].split('}', 1)[0] if isinstance(child.tag, str) and child.tag.startswith('{') else ''
            if namespace not in {
                '',
                SVG_NAMESPACE} or xml_local_name(child.tag) in SVG_BLOCKED_ELEMENTS:
                parent.remove(child)
    for element in root.iter():
        if xml_local_name(element.tag) == 'style':
            if not svg_style_is_safe(element.text or ''):
                element.text = ''
        for attribute, value in list(element.attrib.items()):
            local_name = xml_local_name(attribute)
            namespace = attribute[1:].split('}', 1)[0] if attribute.startswith('{') else ''
            if local_name.startswith('on') or namespace not in {
                '',
                XLINK_NAMESPACE}:
                del element.attrib[attribute]
                continue
            if SVG_UNSAFE_REFERENCE.search(value):
                del element.attrib[attribute]
                continue
            if local_name in {'src', 'href'} and not svg_reference_is_safe(value):
                del element.attrib[attribute]
                continue
            if not ('url(' in value.lower() or local_name == 'style'):
                continue
            if svg_style_is_safe(value):
                continue
            del element.attrib[attribute]
    dimensions = svg_dimensions(root)
    path.write_bytes(ElementTree.tostring(root, encoding = 'utf-8', xml_declaration = True))
    return dimensions

def validate_uploaded_image(suffix: str, path: Path) -> tuple[int, int]:
    if suffix == '.svg':
        return validate_and_sanitize_uploaded_svg(path)
    Image, UnidentifiedImageError = _load_pillow()
    strict_format = {
        '.png': 'PNG',
        '.jpg': 'JPEG',
        '.jpeg': 'JPEG',
        '.webp': 'WEBP',
    }.get(suffix)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(path) as image:
                if strict_format and image.format != strict_format:
                    raise ValueError('图片内容与文件扩展名不一致。')
                (width, height) = image.size
                if width <= 0 or height <= 0 or width > MAX_UPLOAD_DIMENSION or height > MAX_UPLOAD_DIMENSION or width * height > MAX_UPLOAD_PIXELS:
                    raise ValueError('图片像素尺寸过大，请压缩后重试。')
                image.load()
                if suffix in NORMALIZE_UPLOAD_SUFFIXES:
                    # 动图取第一帧；统一落盘为 PNG 防浏览器无法预览 HEIC。
                    if getattr(image, 'is_animated', False):
                        image.seek(0)
                    frame = image.convert('RGBA')
                    normalized = path.with_suffix('.png')
                    frame.save(normalized, format='PNG', optimize=True)
                    if normalized.resolve() != path.resolve():
                        path.unlink(missing_ok=True)
                    return frame.size
                return (width, height)
    except ValueError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning, UnidentifiedImageError, OSError) as error:
        raise ValueError('图片文件已损坏或无法完整解码。') from error


def _finalize_normalized_upload(path: Path, suffix: str) -> Path:
    """若校验阶段把异格式转成了同目录 ``.png``，返回最终路径。"""
    if suffix not in NORMALIZE_UPLOAD_SUFFIXES:
        return path
    png_path = path.with_suffix('.png')
    return png_path if png_path.is_file() else path


def _finalize_uploaded_file(path: Path, suffix: str) -> Path:
    """线程池内完成格式落位与权限收紧，返回最终路径。"""
    final_path = _finalize_normalized_upload(path, suffix)
    restrict_private_file(final_path)
    return final_path

class AssetCatalog:
    '进程本地的资源目录；客户部署只运行一个 app worker。'

    def __init__(self, built_in_root: Path, user_root: Path, studio3d_exports_root: Path | None = None, effect_variants_root: Path | None = None, fonts_root: Path | None = None) -> None:
        self.built_in_root = built_in_root.resolve()
        self.user_root = user_root.resolve()
        self.fonts = FontStore(fonts_root.resolve() if fonts_root else self.user_root.parent / 'fonts')
        self.studio3d_exports_root = studio3d_exports_root.resolve() if studio3d_exports_root else None
        self.effect_variants_root = effect_variants_root.resolve() if effect_variants_root else self.user_root.parent / 'cache' / 'effect-variants'
        self.mutation_lock = RLock()
        self._builtin_loaded = self._user_loaded = False
        self._builtin_loaded_at = 0.0
        self._builtin_fingerprint: tuple[tuple[str, str], ...] | None = None
        self._builtin_items = { }
        self._builtin_paths = { }
        self._user_items = { }
        self._effect_variant_paths = { }
        self._builtin_revision = uuid4().hex
        self._user_revision = uuid4().hex
        #: 内置目录 stale-while-revalidate 重建标志：锁内查改，防并发重复重建。
        self._builtin_rebuilding = False
        # 展示端素材复核缓存：单槽即可（摘要覆盖全部用户素材，不按请求参数无限增长）。
        self._display_review: tuple[float, str | None] | None = None
        #: 文件指纹快照（相对路径 → (mtime_ns, size, ino)）+ 对应摘要：快照未变则跳过整轮 sha256。
        self._display_stamp_cache: tuple[dict[str, tuple[int, int, int]], str | None] | None = None

    def _touch_user_revision(self) -> None:
        self._user_revision = uuid4().hex
        self._display_review = None
        self._display_stamp_cache = None

    def _display_stamp(self) -> str | None:
        """对用户素材目录做一次防符号链接的文件身份摘要；异常返回 None。

        增量：维护 ``相对路径 → (mtime_ns, size, ino)`` 快照并与上一轮比对，
        快照完全一致时直接复用缓存摘要、跳过整轮 sha256；只有文件集合或
        指纹变化才重算。逐文件 lstat 仍保留 —— 内容被原地修改时目录 mtime
        不变，只有文件自身指纹能发现。
        """
        if self.user_root.is_symlink():
            return None
        try:
            root_info = self.user_root.lstat()
        except FileNotFoundError:
            return hashlib.sha256(b'empty').hexdigest()
        except OSError:
            return None
        stamps: dict[str, tuple[int, int, int]] = {
            '': (root_info.st_mtime_ns, root_info.st_size, root_info.st_ino)
        }
        try:
            directories = sorted(self.user_root.iterdir(), key=lambda item: item.name)
        except OSError:
            return None
        for directory in directories:
            try:
                info = directory.lstat()
            except OSError:
                return None
            if stat.S_ISLNK(info.st_mode):
                return None
            if not stat.S_ISDIR(info.st_mode):
                continue
            try:
                children = sorted(directory.iterdir(), key=lambda item: item.name)
            except OSError:
                return None
            for child in children:
                try:
                    child_info = child.lstat()
                except OSError:
                    return None
                if stat.S_ISLNK(child_info.st_mode):
                    return None
                if stat.S_ISREG(child_info.st_mode):
                    stamps[f'{directory.name}/{child.name}'] = (
                        child_info.st_mtime_ns,
                        child_info.st_size,
                        child_info.st_ino,
                    )
        cached = self._display_stamp_cache
        if cached is not None and cached[0] == stamps:
            return cached[1]
        lines = [f'{path}:{mtime_ns}:{size}:{ino}' for path, (mtime_ns, size, ino) in sorted(stamps.items())]
        digest = hashlib.sha256('\n'.join(lines).encode('utf-8')).hexdigest()
        self._display_stamp_cache = (stamps, digest)
        return digest

    def display_user_version(self) -> str | None:
        """展示端使用的用户素材复核版本；API 变更时失效，外部变更由单槽短缓存兜底。"""
        now = time.monotonic()
        with self.mutation_lock:
            cached = self._display_review
        if cached is not None and now - cached[0] < DISPLAY_REVIEW_TTL_SECONDS:
            return cached[1]
        stamp = self._display_stamp()
        with self.mutation_lock:
            self._display_review = (now, stamp)
        return stamp

    def _attach_effect_variant(self, body: dict, path: Path) -> None:
        global _last_effect_variant_prune
        now = time.monotonic()
        if now - _last_effect_variant_prune >= _EFFECT_VARIANT_PRUNE_INTERVAL:
            _last_effect_variant_prune = now
            try:
                prune_effect_variants(self.effect_variants_root)
            except OSError:
                pass
        try:
            generated = effect_variant_payload(path, str(body['assetId']), str(body['version']), self.effect_variants_root)
        except OSError:
            return
        if generated is None:
            return
        (metadata, variant_path) = generated
        with self.mutation_lock:
            body['effectVariant'] = metadata
            self._effect_variant_paths[str(body['assetId'])] = variant_path
        return

    def _scan_builtin(self) -> None:
        """全量重扫内置目录（rglob + stat + Pillow 派生变体）在锁外进行，
        完成后锁内一次性原子替换整份索引；期间到达的请求继续读旧索引。
        """
        items: dict[str, dict] = { }
        paths: dict[str, Path] = { }
        builtin_variants: dict[str, Path] = { }

        def attach(body: dict, resolved: Path) -> None:
            """``_attach_effect_variant`` 的免登记版本：派生结果只进局部字典。"""
            global _last_effect_variant_prune
            now = time.monotonic()
            if now - _last_effect_variant_prune >= _EFFECT_VARIANT_PRUNE_INTERVAL:
                _last_effect_variant_prune = now
                try:
                    prune_effect_variants(self.effect_variants_root)
                except OSError:
                    pass
            try:
                generated = effect_variant_payload(resolved, str(body['assetId']), str(body['version']), self.effect_variants_root)
            except OSError:
                return
            if generated is None:
                return
            (metadata, variant_path) = generated
            body['effectVariant'] = metadata
            builtin_variants[str(body['assetId'])] = variant_path

        for path in self.built_in_root.rglob('*'):
            if path.is_symlink() or not path.is_file() or path.name.startswith('.') or path.suffix.lower() not in SUPPORTED_IMAGE_SUFFIXES:
                continue
            resolved = path.resolve()
            if not resolved.is_relative_to(self.built_in_root):
                continue
            try:
                if not resolved.is_file() or resolved.is_symlink():
                    continue
            except OSError:
                continue
            relative_path = resolved.relative_to(self.built_in_root).as_posix()
            try:
                stat = resolved.stat()
            except OSError:
                continue
            mtime_ns = stat.st_mtime_ns
            version = f'{mtime_ns:x}-{stat.st_size:x}'
            asset_id = f'builtin:{relative_path}'
            body = {
                'assetId': asset_id,
                'name': path.name,
                'relativePath': relative_path,
                'folder': resolved.parent.relative_to(self.built_in_root).as_posix() or '.',
                'source': 'builtin',
                'version': version,
                'url': '/assets/builtin/' + '/'.join(relative_path.split('/')) }
            attach(body, resolved)
            items[asset_id] = body
            paths[relative_path] = resolved
        now = time.monotonic()
        with self.mutation_lock:
            # 非 builtin 的派生路径取「锁内最新值」：重建期间并发的用户素材写入不会被旧快照冲掉。
            merged = {
                key: path
                for key, path in self._effect_variant_paths.items()
                if not key.startswith('builtin:')
            }
            merged.update(builtin_variants)
            self._builtin_items = items
            self._builtin_paths = paths
            self._effect_variant_paths = merged
            self._builtin_loaded = True
            self._builtin_loaded_at = now
            # 只在内容真的变了才换 revision：否则客户端每 TTL 周期都会白白重拉目录。
            fingerprint = tuple(
                sorted(
                    (str(body['relativePath']), str(body['version']))
                    for body in items.values()
                )
            )
            if fingerprint != self._builtin_fingerprint:
                self._builtin_fingerprint = fingerprint
                self._builtin_revision = uuid4().hex

    def _rebuild_builtin(self) -> None:
        """同步重建（首次加载路径用）：标志位已由 ``_load_builtin`` 在锁内置位，这里只负责清位。"""
        try:
            self._scan_builtin()
        except Exception:
            # 重扫失败保留旧索引（首次加载失败则保持未加载态，下个请求会再试），不拖垮路由。
            logger.warning('内置素材目录重扫失败', exc_info=True)
        finally:
            with self.mutation_lock:
                self._builtin_rebuilding = False

    def _load_builtin(self) -> None:
        with self.mutation_lock:
            fresh = self._builtin_loaded and (time.monotonic() - self._builtin_loaded_at) < BUILTIN_REFRESH_TTL_SECONDS
            first_load = not self._builtin_loaded
            if fresh or self._builtin_rebuilding:
                return
            self._builtin_rebuilding = True
        if first_load:
            # 首次加载没有旧索引可用：同步扫一次，保持「返回前目录必已加载」的既有语义。
            # 并发首访已由 ``_builtin_rebuilding`` 挡住，输的一方直接复用赢家的结果。
            self._rebuild_builtin()
            return
        # 已有旧索引：stale-while-revalidate —— 用旧数据立即服务，重建丢后台线程。
        threading.Thread(target=self._rebuild_safely, name='builtin-assets-rebuild', daemon=True).start()

    def _rebuild_safely(self) -> None:
        """后台重建包装：吞掉异常（旧索引继续服务），并复位重建标志。"""
        try:
            self._scan_builtin()
        except Exception:
            # 重扫失败保留旧索引（下个 TTL 周期会再试），不拖垮路由。
            logger.warning('内置素材目录重扫失败', exc_info=True)
        finally:
            with self.mutation_lock:
                self._builtin_rebuilding = False

    def reload_builtin(self) -> None:
        """强制重扫内置素材目录（业务恢复后 / 部署方增删文件后）。"""
        with self.mutation_lock:
            self._builtin_loaded = False
            self._builtin_loaded_at = 0.0
            # 标志位已置位说明有重建在途：它的扫描起点在置位之后，结果即本次强制重扫。
            # 若直接排队二次扫描，先到的调用会在赢家清位的瞬间返回未加载的旧状态。
            if self._builtin_rebuilding:
                return
            self._builtin_rebuilding = True
        try:
            self._scan_builtin()
        except Exception:
            logger.warning('内置素材目录重扫失败', exc_info=True)
        finally:
            with self.mutation_lock:
                self._builtin_rebuilding = False

    def _load_user(self) -> None:
        with self.mutation_lock:
            if self._user_loaded:
                return
            for directory in self.user_root.iterdir():
                path = user_asset_file(self.user_root, directory.name)
                if path is None:
                    continue
                try:
                    body = user_asset_payload(self.user_root, directory.name, path)
                    self._attach_effect_variant(body, path)
                    self._user_items[f'user:{directory.name}'] = body
                except OSError:
                    continue
            if self.studio3d_exports_root and self.studio3d_exports_root.is_dir():
                for folder in self.studio3d_exports_root.iterdir():
                    if not folder.is_dir() or folder.name.startswith('.'):
                        continue
                    (export_roles, export_order) = studio3d_export_metadata(folder)
                    for path in folder.iterdir():
                        if not path.is_file() or path.name.startswith('.') or path.suffix.lower() not in {'.png', '.webp'}:
                            continue
                        try:
                            body = studio3d_export_payload(folder.name, path, export_roles.get(path.name, ''), export_order.get(path.name))
                        except OSError:
                            continue
                        self._attach_effect_variant(body, path)
                        self._user_items[body['assetId']] = body
            self._user_loaded = True

    def versions(self) -> dict[str, str]:
        self._load_builtin()
        self._load_user()
        return {
            'builtin': self._builtin_revision,
            'user': self._user_revision }

    def builtin_items(self) -> list[dict]:
        self._load_builtin()
        with self.mutation_lock:
            items = [dict(item) for item in self._builtin_items.values()]
        items.sort(key = lambda item: (item['folder'], item['name'].casefold()))
        return items

    def user_items(self) -> list[dict]:
        self._load_user()
        # 逐条目 stat 换成复用展示端已有的「文件指纹快照」（``_display_stamp`` 维护的
        # ``相对路径 → (mtime_ns, size, ino)``，覆盖全部用户素材）：快照里存在即
        # 磁盘上还活着，免掉每条目一次 stat；快照不可用时回退逐条细查（行为不变）。
        with self.mutation_lock:
            self._display_stamp()
            snapshots = self._display_stamp_cache[0] if self._display_stamp_cache is not None else None
            stale_ids = []
            for asset_id, item in self._user_items.items():
                if item.get('source') == 'user':
                    raw_id = asset_id.removeprefix('user:')
                    if snapshots is not None and raw_id in snapshots:
                        continue
                    if user_asset_file(self.user_root, raw_id) is not None:
                        continue
                    stale_ids.append(asset_id)
                    continue
                if item.get('source') == 'studio3d-export':
                    raw_path = asset_id.removeprefix('studio3d:')
                    (folder_name, separator, filename) = raw_path.partition('/')
                    if separator and self.studio3d_exports_root is not None and studio3d_export_file(self.studio3d_exports_root, folder_name, filename) is not None:
                        continue
                    stale_ids.append(asset_id)
            if stale_ids:
                for asset_id in stale_ids:
                    self._user_items.pop(asset_id, None)
                self._touch_user_revision()
            items = [dict(item) for item in self._user_items.values()]
        items.sort(key = user_asset_sort_key)
        return items

    def builtin_path(self, relative_path: str) -> Path | None:
        """把目录内的内置相对路径映射到其文件；不存在时为 None。"""
        key = relative_path.strip('/')
        self._load_builtin()
        with self.mutation_lock:
            path = self._builtin_paths.get(key)
        if path is not None and not path.is_file():
            # 文件已被删除 / 替换：立刻重扫，避免 FileResponse 抛 500 而不是干净的 404。
            self.reload_builtin()
            with self.mutation_lock:
                path = self._builtin_paths.get(key)
        return path if path is not None and path.is_file() else None

    def builtin_asset_exists(self, asset_id: str) -> bool:
        """内置资源 id 是否在目录中。"""
        self._load_builtin()
        with self.mutation_lock:
            return asset_id in self._builtin_items

    def asset_exists(self, asset_id: str) -> bool:
        if asset_id.startswith('user:'):
            self._load_user()
            with self.mutation_lock:
                return asset_id in self._user_items
        if asset_id.startswith('builtin:'):
            return self.builtin_asset_exists(asset_id)
        if asset_id.startswith('studio3d:'):
            self._load_user()
            separator = asset_id.find('/', len('studio3d:'))
            if separator > 0 and self.studio3d_exports_root is not None:
                # 导出素材必须能落到真实文件，防登记 id 已删但磁盘同名文件掩护。
                folder_name, filename = asset_id[len('studio3d:') : separator], asset_id[separator + 1 :]
                if studio3d_export_file(self.studio3d_exports_root, folder_name, filename) is not None:
                    return True
            with self.mutation_lock:
                return asset_id in self._user_items
        return asset_id.startswith('font:') and self.fonts.entry(asset_id) is not None

    def register_user(self, asset_id: str, path: Path, dimensions: tuple[int, int]) -> dict:
        self._load_user()
        body = user_asset_payload(self.user_root, asset_id, path, dimensions)
        self._attach_effect_variant(body, path)
        with self.mutation_lock:
            self._user_items[body['assetId']] = body
            self._touch_user_revision()
        return dict(body)

    def register_studio3d_export(self, folder_name: str, path: Path) -> dict:
        self._load_user()
        (export_roles, export_order) = studio3d_export_metadata(path.parent)
        body = studio3d_export_payload(folder_name, path, export_roles.get(path.name, ''), export_order.get(path.name))
        self._attach_effect_variant(body, path)
        with self.mutation_lock:
            self._user_items[body['assetId']] = body
            self._touch_user_revision()
        return dict(body)

    def reload_user(self) -> None:
        """业务恢复后强制重扫用户 / studio3d 素材目录。"""
        with self.mutation_lock:
            self._user_loaded = False
            self._user_items = {}
            self._effect_variant_paths = {
                key: path
                for key, path in self._effect_variant_paths.items()
                if key.startswith("builtin:")
            }
            self._touch_user_revision()
        self._load_user()

    def remove_user(self, full_asset_id: str) -> None:
        self._load_user()
        with self.mutation_lock:
            self._user_items.pop(full_asset_id, None)
            self._effect_variant_paths.pop(full_asset_id, None)
            self._touch_user_revision()

    def remove_studio3d_folder(self, folder_name: str) -> None:
        self._load_user()
        prefix = f'studio3d:{folder_name}/'
        with self.mutation_lock:
            removed_ids = [asset_id for asset_id in self._user_items if asset_id.startswith(prefix)]
            for asset_id in removed_ids:
                self._user_items.pop(asset_id, None)
                self._effect_variant_paths.pop(asset_id, None)
            if removed_ids:
                self._touch_user_revision()

    def effect_variant_path(self, asset_id: str) -> Path | None:
        # 缓存有效期内直接查已缓存索引；只在该索引未加载时补一次加载，
        # 避免每请求都空转 _load_builtin 的锁 + TTL 判定。
        with self.mutation_lock:
            ready = self._builtin_loaded and self._user_loaded
        if not ready:
            self._load_builtin()
            self._load_user()
        with self.mutation_lock:
            path = self._effect_variant_paths.get(asset_id)
        return path if path is not None and path.is_file() else None

def document_uses_asset(value, asset_id: str) -> bool:
    """``asset_id`` 可为 ``user:<hex>`` 或裸 hex（如电视 ``screenImage.assetId``）。"""
    bare = asset_id.removeprefix('user:')
    if isinstance(value, dict):
        return any(document_uses_asset(item, asset_id) for item in value.values())
    if isinstance(value, list):
        return any(document_uses_asset(item, asset_id) for item in value)
    return value in (asset_id, bare)

@router.get('/builtin', response_model=None)
def list_builtin_assets(request: Request, response: Response, _viewer: LicensedViewer) -> dict | Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    versions = request.app.state.asset_catalog.versions()
    etag = make_etag('assets-builtin', versions['builtin'])
    if request_etag_matches(request, etag):
        return not_modified(etag)
    items = request.app.state.asset_catalog.builtin_items()
    set_private_revalidate(response, etag)
    return {
        'items': items,
        'total': len(items),
        'catalogVersion': versions['builtin'] }

@router.get('/user', response_model=None)
def list_user_assets(request: Request, response: Response, database: DatabaseSession, viewer: LicensedViewer) -> dict | Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    versions = request.app.state.asset_catalog.versions()
    allowed_asset_ids = viewer_user_asset_ids(database, viewer)
    etag_parts = ['assets-user', versions['user']]
    if allowed_asset_ids is not None:
        etag_parts.extend(sorted(allowed_asset_ids))
    etag = make_etag(*etag_parts)
    if request_etag_matches(request, etag):
        return not_modified(etag)
    items = request.app.state.asset_catalog.user_items()
    if allowed_asset_ids is not None:
        items = [item for item in items if item['assetId'].removeprefix('user:') in allowed_asset_ids]
    set_private_revalidate(response, etag)
    return {
        'items': items,
        'total': len(items),
        'maxUploadPixels': MAX_UPLOAD_PIXELS,
        'maxUploadBytes': MAX_UPLOAD_BYTES,
        'maxTotalBytes': MAX_USER_ASSET_TOTAL_BYTES,
        'maxCount': MAX_USER_ASSET_COUNT,
        'catalogVersion': versions['user'] }

@router.get('/version', response_model=None)
def asset_catalog_version(request: Request, response: Response, _viewer: LicensedViewer) -> dict | Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    versions = request.app.state.asset_catalog.versions()
    etag = make_etag('assets-version', versions['builtin'], versions['user'])
    if request_etag_matches(request, etag):
        return not_modified(etag)
    set_private_revalidate(response, etag)
    return versions

def _cleanup_upload_directory(directory: Path) -> None:
    try:
        for leftover in directory.glob('*'):
            leftover.unlink(missing_ok=True)
        directory.rmdir()
    except OSError:
        pass


@router.post('/user', status_code = status.HTTP_201_CREATED)
async def upload_user_asset(request: Request, _user: LicensedUser) -> dict:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    encoded_name = request.headers.get('x-file-name', '')
    try:
        filename = unquote(encoded_name)
    except (UnicodeError, ValueError) as error:
        raise HTTPException(status_code = 422, detail = '图片文件名无效。') from error
    if not filename or filename in {'.', '..'} or filename.startswith('.') or Path(filename).name != filename or '/' in filename or '\\' in filename or any(ord(character) < 32 or ord(character) == 127 for character in filename) or len(filename.encode('utf-8')) > 240:
        raise HTTPException(status_code = 422, detail = '图片文件名无效，请保留普通文件名后重试。')
    suffix = Path(filename).suffix.lower()
    if suffix not in UPLOAD_IMAGE_SUFFIXES:
        raise HTTPException(
            status_code=422,
            detail='仅支持 PNG、JPG/JPEG、WebP、SVG、GIF、BMP、TIFF、AVIF、HEIC/HEIF 和 ICO 图片。',
        )
    root = request.app.state.settings.user_assets_dir.resolve()
    # 配额检查放在写盘之前：等 20 MiB 流完再拒绝既浪费传输，也可能把剩余空间写没。
    used_bytes, used_count = await durable_work(user_asset_usage, root)
    if used_count >= MAX_USER_ASSET_COUNT:
        raise HTTPException(
            status_code=409,
            detail=f'图片数量已达上限（{MAX_USER_ASSET_COUNT} 张），请先删除不用的图片。',
        )
    if used_bytes + MAX_UPLOAD_BYTES > MAX_USER_ASSET_TOTAL_BYTES:
        raise HTTPException(
            status_code=409,
            detail='图片库剩余空间不足，请先删除不用的图片后再上传。',
        )
    asset_id = uuid4().hex
    directory = root / asset_id
    path = directory / filename
    try:
        await durable_work(ensure_private_dir, directory)
        # 流式落盘：边收边写、超限/断流自动清理、同目录 rename 落位无半写文件。
        await spool_upload(request, path, limit=MAX_UPLOAD_BYTES, empty_detail='请选择需要上传的图片。')
        try:
            # Pillow/HEIF 解码放到线程池防阻塞事件循环；durable_work 保证客户端断开时不留下半写素材。
            dimensions = await durable_work(validate_uploaded_image, suffix, path)
        except ValueError as error:
            raise HTTPException(status_code = 422, detail = str(error)) from error
        path = await durable_work(_finalize_uploaded_file, path, suffix)
    except ResourceHTTPError:
        await durable_work(_cleanup_upload_directory, directory)
        raise
    except Exception as error:
        await durable_work(_cleanup_upload_directory, directory)
        if isinstance(error, OSError):
            raise ResourceHTTPError(
                500,
                "image-upload",
                "图片保存失败，请检查剩余空间与存储权限后重试。",
                error,
            ) from error
        raise
    try:
        # 素材目录扫描、Alpha 裁切与元数据落盘统一在线程池执行，只返回纯数据。
        return await durable_work(
            request.app.state.asset_catalog.register_user, asset_id, path, dimensions
        )
    except OSError as error:
        await durable_work(_cleanup_upload_directory, directory)
        raise ResourceHTTPError(
            500, "image-upload", "图片保存失败，请检查剩余空间与存储权限后重试。", error
        ) from error

@router.get('/user/{asset_id}')
def read_user_asset(asset_id: str, request: Request, viewer: LicensedViewer) -> Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    with request.app.state.database.session_factory() as database:
        require_viewer_user_asset(database, viewer, asset_id)
    root = request.app.state.settings.user_assets_dir.resolve()
    path = user_asset_file(root, asset_id, strict=True)
    if path is None:
        raise ResourceHTTPError(404, 'image-read', '图片不存在。', missing=True)
    return _served_image(path, request)

@router.get('/effect-variant')
def read_effect_variant(request: Request, asset_id: str = Query(alias = 'assetId')) -> FileResponse:
    catalog = request.app.state.asset_catalog
    authorization_response = Response()
    viewer = licensed_viewer(request, authenticated_short_lived_viewer(request, authorization_response))
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    with request.app.state.database.session_factory() as database:
        if asset_id.startswith('user:'):
            require_viewer_user_asset(database, viewer, asset_id.removeprefix('user:'))
        elif asset_id.startswith('builtin:'):
            if not catalog.builtin_asset_exists(asset_id):
                raise ResourceHTTPError(404, 'image-read', '效果图片不存在。', missing=True)
        elif not asset_id.startswith('studio3d:'):
            raise ResourceHTTPError(404, 'image-read', '效果图片不存在。', missing=True)
        try:
            path = catalog.effect_variant_path(asset_id)
        except OSError as error:
            raise ResourceHTTPError(500, 'image-read', '效果图片读取失败，请检查存储状态后重试。', error) from error
        if path is None:
            raise ResourceHTTPError(404, 'image-read', '效果图片不存在。', missing=True)
    try:
        if not path.is_file():
            raise ResourceHTTPError(404, 'image-read', '效果图片不存在。', missing=True)
        response = FileResponse(path, media_type = 'image/png')
    except ResourceHTTPError:
        raise
    except OSError as error:
        raise ResourceHTTPError(500, 'image-read', '效果图片读取失败，请检查存储状态后重试。', error) from error
    # 缓存键已含源素材指纹（assetId + version），覆盖上传即换键：与 _served_image
    # 的指纹派生图同一策略，可 immutable。
    response.headers['Cache-Control'] = 'private, max-age=31536000, immutable'
    for key, value in authorization_response.raw_headers:
        if key.lower() != b'set-cookie':
            continue
        response.raw_headers.append((key, value))
    return response

@router.get('/studio3d-export/{folder_name}/{filename}')
def read_studio3d_export(folder_name: str, filename: str, request: Request, viewer: LicensedViewer) -> Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    root = request.app.state.settings.studio3d_exports_dir.resolve()
    folder = unquote(folder_name)
    name = unquote(filename)
    try:
        path = studio3d_export_file(root, folder, name)
    except OSError as error:
        raise ResourceHTTPError(500, 'image-read', '导出图片读取失败，请检查存储状态后重试。', error) from error
    if path is None:
        raise ResourceHTTPError(404, 'image-read', '导出图片不存在。', missing=True)
    with request.app.state.database.session_factory() as database:
        # 导图素材读取侧校验与删除/覆盖共用同一份白名单（收敛）。
        require_viewer_asset(database, viewer, f'studio3d:{folder}/{name}')
    return _served_image(path, request)

@router.delete('/user/{asset_id}', status_code = status.HTTP_204_NO_CONTENT)
def delete_user_asset(asset_id: str, request: Request, database: DatabaseSession, _user: LicensedUser) -> Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    catalog = request.app.state.asset_catalog
    with catalog.mutation_lock:
        root = request.app.state.settings.user_assets_dir.resolve()
        path = user_asset_file(root, asset_id)
        if path is None:
            raise HTTPException(status_code = 404, detail = '图片不存在。')
        full_asset_id = f'user:{asset_id}'
        from ..studio3d.draft_refs import project_ids_referencing_assets

        indexed_project_ids = project_ids_referencing_assets(database, {full_asset_id})
        matched_project_ids: list[str]
        if indexed_project_ids is not None:
            matched_project_ids = sorted(indexed_project_ids)
        else:
            # 索引不可用/损坏时回退逐条枚举已提交引用方；读不出来的草稿直接 409（证明不了安全就不能删）。
            matched_project_ids = [
                str(project_id)
                for project_id, document in saved_project_documents(database)
                if document_uses_asset(document, full_asset_id)
            ]
        usages: list[str] = []
        if matched_project_ids:
            project_names = {
                item.id: item.name
                for item in database.scalars(
                    select(Project).where(Project.id.in_(matched_project_ids))
                ).all()
            }
            usages = [project_names.get(project_id, project_id) for project_id in matched_project_ids]
        if document_uses_asset(
            {'customPopups': global_popups(database, require_readable=True)}, full_asset_id
        ):
            usages.append('全局组合弹窗')
        if usages:
            raise HTTPException(status_code = status.HTTP_409_CONFLICT, detail = { 'code': 'ASSET_IN_USE', 'message': f'图片正在被仪表盘“{"、".join(usages)}”使用，请先替换或移除后再删除。', 'projects': usages })
        studio_draft = read_current_studio_draft(database) or { }
        if full_asset_id in studio_asset_ids(studio_draft.get('scene') or { }):
            raise HTTPException(status_code = status.HTTP_409_CONFLICT, detail = { 'code': 'ASSET_IN_USE', 'message': '图片正在被户型图绘制使用，请先替换或移除后再删除。' })
        path.unlink()
        catalog.remove_user(full_asset_id)
        try:
            path.parent.rmdir()
        except OSError:
            pass
        return Response(status_code = status.HTTP_204_NO_CONTENT)

def read_builtin_asset(relative_path: str, request: Request) -> Response:
    require_license_feature(request, feature_codes.FEATURE_ASSETS)
    try:
        path = request.app.state.asset_catalog.builtin_path(relative_path)
    except OSError as error:
        raise ResourceHTTPError(500, 'image-read', '素材读取失败，请检查存储状态后重试。', error) from error
    if path is None:
        raise ResourceHTTPError(404, 'image-read', '素材不存在。', missing=True)
    return _served_image(path, request)


def _served_image(path: Path, request: Request) -> Response:
    """按显示尺寸返回派生副本；不需要 / 做不到时原样返回原图。

    ``displaySize`` 是纯优化参数：解析失败、SVG、派生失败都静默回落原图。
    """
    try:
        if not path.is_file():
            raise ResourceHTTPError(404, 'image-read', '图片不存在。', missing=True)
        display = parse_display_request(dict(request.query_params))
        if display is not None and supports_display_derivative(path):
            cache = getattr(request.app.state, 'display_images', None)
            derived = cache.get_or_create(path, display) if cache is not None else None
            if derived is not None:
                response = FileResponse(derived, media_type = 'image/webp')
                # 缓存键含源文件指纹（大小 + mtime），覆盖上传会换键，因此可以是 immutable。
                response.headers['Cache-Control'] = 'private, max-age=31536000, immutable'
                return response
        response = FileResponse(path, media_type = UPLOAD_CONTENT_TYPES.get(path.suffix.lower()))
        response.headers['Cache-Control'] = 'private, no-cache'
        return response
    except ResourceHTTPError:
        raise
    except FileNotFoundError as error:
        raise ResourceHTTPError(404, 'image-read', '图片不存在。', error, missing=True) from error
    except OSError as error:
        raise ResourceHTTPError(500, 'image-read', '图片读取失败，请检查存储状态后重试。', error) from error