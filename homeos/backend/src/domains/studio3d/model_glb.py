"""静态 GLB 装饰模型的结构校验（对齐上游 `studio_model_glb.py`）。

为什么不用 three 的后端等价物：后端没有 three，也不该为「看一个文件是否合法」引入
几百 MB 的依赖。这里只做**容器与结构级**校验 —— GLB 是自描述的二进制容器（JSON
chunk + BIN chunk），读头 + 读 JSON + 校验 bufferView/accessor 边界与贴图头就能判定
绝大多数问题：

- 魔数不是 ``glTF`` / 版本不是 2 → 不是 GLB 2.0；
- chunk 对齐/长度/JSON 非法或包含非有限数值 → 容器损坏；
- 场景里没有可摆放的网格（只有相机/灯光/空节点）、节点成环或重复挂载；
- accessor 组件类型/数量/跨度、byteStride 对齐与 bufferView/BIN 边界越界；
- 索引越界、顶点含 NaN/Inf 等非有限数值；
- 贴图必须是内嵌 PNG/JPEG（静态单帧），且边长/合计像素在限制内；
- 三角面 / 节点 / 图元 / 贴图 / 材质 / 表项数量超限；
- 动画/蒙皮/相机/权重/稀疏 accessor 等非静态内容被拒绝。

本项目有意保留的增强（不放宽校验逻辑，只保留已确认的放宽配额）：
单模型上限、模型库容量、节点/图元/贴图等配额保持 HomeOS 既有更宽松口径。

所有失败都抛 :func:`models.model_error`（携带稳定 ``apiErrorCode``），文案由
``API_ERROR['STUDIO3D_MODEL_INVALID']`` 加原因拼出。
"""

from __future__ import annotations

import io
import json
import logging
import math
import struct
from dataclasses import dataclass

from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

# ---------------------------------------------------------------------------
# 异常工厂（从 models.py 搬来，消除 model_glb ↔ models 循环 import）
# ---------------------------------------------------------------------------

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

_logger = logging.getLogger("homeos.studio3d.model_glb")

#: GLB 容器魔数与版本。
GLB_MAGIC = b"glTF"
GLB_VERSION = 2

#: JSON chunk / BIN chunk 的类型标记（小端 ``0x4E4F534A`` / ``0x004E4942``）。
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942

#: 单模型三角面上限（6 万）。家具级装饰到这个量级已经很奢侈。
MAX_TRIANGLES = 60_000
#: 节点 / 网格 / 图元 / 场景 / 访问器 / bufferView 数量上限（HomeOS 既有放宽口径）。
MAX_NODES = 2_048
MAX_MESHES = 512
MAX_PRIMITIVES = 4_096
MAX_SCENES = 32
MAX_ACCESSORS = 2_048
MAX_BUFFER_VIEWS = 2_048
MAX_MATERIALS = 512
#: 贴图 / 图片数量上限。
MAX_IMAGES = 32
MAX_TEXTURE_LINKS = 64
#: 贴图边长上限（像素）。超过 2048 的装饰贴图意义不大，却显著拖慢首屏。
MAX_IMAGE_SIDE = 2_048
#: 全部贴图的**像素总量**上限（上游 `imagePixels`）。
MAX_IMAGE_PIXELS = 16 * 1024 * 1024
#: 属性总字节上限（顶点+索引），约 24 MiB。
MAX_ATTRIBUTE_BYTES = 24 * 1024 * 1024

#: 允许内嵌的贴图 MIME。
ALLOWED_IMAGE_MIMES = frozenset({"image/png", "image/jpeg"})

#: 上游允许声明的扩展。
SUPPORTED_EXTENSIONS = frozenset(
    {
        "KHR_materials_emissive_strength",
        "KHR_materials_unlit",
        "KHR_texture_transform",
    }
)
#: 旧版高光光泽工作流：只允许出现在 extensionsUsed，并兼容带该扩展的旧模型。
LEGACY_SPECULAR_GLOSSINESS = "KHR_materials_pbrSpecularGlossiness"

#: 允许的扩展（含旧版兼容项）。未知扩展会阻断上传，不再静默放行。
KNOWN_EXTENSIONS = SUPPORTED_EXTENSIONS | {LEGACY_SPECULAR_GLOSSINESS}

#: accessor 组件类型 → struct 格式字符。
COMPONENTS = {
    5120: "b",
    5121: "B",
    5122: "h",
    5123: "H",
    5125: "I",
    5126: "f",
}
#: accessor 类型 → 每元素分量数。
COMPONENTS_PER_VALUE = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
}
#: 合法索引 accessor 的组件类型（无符号整数）。
INDEX_COMPONENTS = frozenset({5121, 5123, 5125})

#: 上游统一损坏文案（用于确实无法归因到业务语义的结构错误）。
INVALID_GLB = "无法读取模型数据，请在建模软件中重新导出静态 GLB 2.0。"

_SIMPLIFY_MESH = "请减少模型面数或简化重复细节，再导出 GLB。"
_MERGE_PARTS = "请在建模软件中按相同材质合并零件，再导出 GLB。"
_RESIZE_IMAGES = "请缩小贴图尺寸，再导出 GLB。"

#: 表项数量上限（标签、上限、超限建议）。
_TABLE_BUDGETS = (
    ("meshes", "网格", MAX_MESHES, _MERGE_PARTS),
    ("nodes", "模型节点（含分组）", MAX_NODES, "请合并层级或移除多余分组，再导出 GLB。"),
    ("materials", "材质", MAX_MATERIALS, "请合并重复材质，再导出 GLB。"),
    ("images", "贴图", MAX_IMAGES, "请复用或合并贴图，再导出 GLB。"),
    ("textures", "贴图引用", MAX_TEXTURE_LINKS, "请减少材质中重复的贴图引用，再导出 GLB。"),
    ("samplers", "贴图采样设置", MAX_TEXTURE_LINKS, "请统一贴图采样设置，再导出 GLB。"),
    ("scenes", "文件内场景", MAX_SCENES, "请只导出需要摆放的场景。"),
    ("accessors", "网格数据项", MAX_ACCESSORS, _MERGE_PARTS),
    ("bufferViews", "网格与贴图数据块", MAX_BUFFER_VIEWS, _MERGE_PARTS),
    ("buffers", "内嵌数据区", 1, "请将网格和贴图嵌入同一个 GLB 文件。"),
)


@dataclass(frozen=True, slots=True)
class GlbSummary:
    """校验通过后的摘要（用于日志与前端展示「多少面」）。"""

    triangles: int
    nodes: int
    meshes: int
    images: int
    #: 贴图合计像素（`imagePixels`；校验时逐张统计 PNG/JPEG 尺寸）。
    image_pixels: int = 0
    #: 已声明但不属于基础支持的扩展名（例如旧版高光光泽扩展），仅供诊断。
    unknown_extensions: tuple[str, ...] = ()


def _finite_json_float(text: str) -> float:
    value = float(text)
    if not math.isfinite(value):
        raise ValueError("GLB JSON 包含非有限数值。")
    return value


def _reject_json_constant(text: str) -> float:
    raise ValueError(f"GLB JSON 包含非有限常量：{text}")


def _finite_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _decode_json_chunk(chunk: bytes) -> dict:
    try:
        parsed = json.loads(
            chunk.decode("utf-8").rstrip("\x00 "),
            parse_float=_finite_json_float,
            parse_constant=_reject_json_constant,
        )
    except (UnicodeDecodeError, ValueError, TypeError) as error:
        raise model_error("GLB 的 JSON 分块无法解析。") from error
    if not isinstance(parsed, dict):
        raise model_error("GLB 的 JSON 分块不是对象。")
    return parsed


def _parse_container(buffer: bytes) -> tuple[dict, bytes]:
    """拆 GLB 容器，返回 ``(gltf_json, bin_chunk)``。

    严格按 GLB 2.0 规范校验 12 字节头 + 有且仅有的 JSON/BIN 两个 4 字节对齐分块，
    并拒绝超出精确长度的尾随数据。
    """
    if len(buffer) < 20:
        raise model_error("文件不是有效的 GLB（长度不足 20 字节）。")
    magic, version, total_length = struct.unpack_from("<4sII", buffer, 0)
    if magic != GLB_MAGIC:
        raise model_error("文件不是 GLB（魔数不是 glTF）。")
    if version != GLB_VERSION:
        raise model_error(f"只支持 GLB 2.0（当前版本 {version}）。")
    if total_length != len(buffer):
        raise model_error("GLB 头部声明长度与实际字节数不一致。")

    json_length, json_type = struct.unpack_from("<II", buffer, 12)
    if json_type != CHUNK_JSON:
        raise model_error("GLB 缺少 JSON 分块。")
    if json_length == 0 or json_length % 4 != 0:
        raise model_error("GLB 的 JSON 分块长度无效。")
    json_end = 20 + json_length
    if json_end + 8 > len(buffer):
        raise model_error("GLB 分块长度越界（文件被截断或损坏）。")
    json_payload = _decode_json_chunk(buffer[20:json_end])

    bin_length, bin_type = struct.unpack_from("<II", buffer, json_end)
    if bin_type != CHUNK_BIN:
        raise model_error("GLB 缺少 BIN 分块。")
    if bin_length % 4 != 0:
        raise model_error("GLB 的 BIN 分块未按 4 字节对齐。")
    bin_start = json_end + 8
    if bin_start + bin_length != len(buffer):
        raise model_error("GLB 分块长度越界（文件被截断或损坏）。")
    bin_payload = buffer[bin_start : bin_start + bin_length]
    return json_payload, bin_payload


def _number(value: object, minimum: int = 0, maximum: int | None = None) -> int:
    """校验 JSON 数值为有限范围内的整数（不接受 bool / float）。"""
    if type(value) is not int:
        raise model_error(INVALID_GLB)
    if value < minimum or (maximum is not None and value > maximum):
        raise model_error(INVALID_GLB)
    return value


def _entry(values: list, index: object):
    if type(index) is not int or not (0 <= index < len(values)):
        raise model_error(INVALID_GLB)
    return values[index]


def _read_table(document: dict, key: str) -> list[dict]:
    raw = document.get(key, [])
    if not isinstance(raw, list):
        raise model_error(f"GLB 的 {key} 字段格式无效。")
    for item in raw:
        if not isinstance(item, dict):
            raise model_error(f"GLB 的 {key} 字段格式无效。")
    return raw


def _model_tables(document: dict) -> dict[str, list[dict]]:
    tables = {key: _read_table(document, key) for key, *_ in _TABLE_BUDGETS}
    for key, label, limit, advice in _TABLE_BUDGETS:
        actual = len(tables[key])
        if actual > limit:
            raise model_error(f"{label} {actual:,} 项（上限 {limit:,} 项）。{advice}")
    parts = 0
    for mesh in tables["meshes"]:
        primitives = mesh.get("primitives", [])
        if not isinstance(primitives, list):
            raise model_error("GLB 的网格图元格式无效。")
        for primitive in primitives:
            if not isinstance(primitive, dict):
                raise model_error("GLB 的网格图元格式无效。")
        parts += len(primitives)
    if parts > MAX_PRIMITIVES:
        raise model_error(f"网格 {parts:,} 项（上限 {MAX_PRIMITIVES:,} 项）。{_MERGE_PARTS}")
    return tables


def _validate_extensions(document: dict, materials: list[dict]) -> None:
    message = "此 GLB 使用了当前不支持的扩展，请导出普通 GLB。"
    legacy_declared = False
    for key in ("extensionsUsed", "extensionsRequired"):
        names = document.get(key, [])
        if not isinstance(names, list) or len(names) > 64 or not all(isinstance(name, str) for name in names):
            raise model_error(message)
        unsupported = set(names) - SUPPORTED_EXTENSIONS
        if key == "extensionsUsed" and LEGACY_SPECULAR_GLOSSINESS in unsupported:
            legacy_declared = True
            unsupported.remove(LEGACY_SPECULAR_GLOSSINESS)
        if unsupported:
            raise model_error(message)

    legacy_used = False
    for material in materials:
        extensions = material.get("extensions", {})
        if extensions is None:
            continue
        if not isinstance(extensions, dict):
            raise model_error(message)
        for name in extensions:
            if name in SUPPORTED_EXTENSIONS:
                continue
            if name == LEGACY_SPECULAR_GLOSSINESS and legacy_declared:
                legacy_used = True
                continue
            raise model_error(message)
    if legacy_used and not legacy_declared:
        raise model_error(message)


def _validate_texture_links(tables: dict[str, list[dict]]) -> None:
    images = tables["images"]
    textures = tables["textures"]
    samplers = tables["samplers"]
    for texture in textures:
        _entry(images, texture.get("source"))
        if "sampler" in texture:
            _entry(samplers, texture["sampler"])
    for material in tables["materials"]:
        surface = material.get("pbrMetallicRoughness", {})
        if not isinstance(surface, dict):
            raise model_error("GLB 的材质表面格式无效。")
        for section, keys in (
            (surface, ("baseColorTexture", "metallicRoughnessTexture")),
            (material, ("normalTexture", "occlusionTexture", "emissiveTexture")),
        ):
            for key in keys:
                if key not in section:
                    continue
                texture = section[key]
                if not isinstance(texture, dict):
                    raise model_error("GLB 的材质贴图引用格式无效。")
                _entry(textures, texture.get("index"))
        extensions = material.get("extensions")
        if isinstance(extensions, dict):
            legacy = extensions.get(LEGACY_SPECULAR_GLOSSINESS)
            if isinstance(legacy, dict):
                for key in ("diffuseTexture", "specularGlossinessTexture"):
                    texture = legacy.get(key)
                    if texture is None:
                        continue
                    if not isinstance(texture, dict):
                        raise model_error("GLB 的材质贴图引用格式无效。")
                    _entry(textures, texture.get("index"))


def _geometry_views(tables: dict[str, list[dict]], binary: bytes) -> list[tuple[int, int, int | None]]:
    buffers = tables["buffers"]
    if not buffers:
        if tables["bufferViews"] or tables["accessors"]:
            raise model_error(INVALID_GLB)
        return []
    buffer = buffers[0]
    if "uri" in buffer:
        raise model_error("GLB 必须内嵌网格和贴图。")
    limit = _number(buffer.get("byteLength"), 1, len(binary))
    if len(binary) - limit > 3:
        raise model_error(INVALID_GLB)
    views: list[tuple[int, int, int | None]] = []
    for descriptor in tables["bufferViews"]:
        _number(descriptor.get("buffer", 0), 0, 0)
        offset = _number(descriptor.get("byteOffset", 0), 0, limit)
        length = _number(descriptor.get("byteLength"), 1, limit)
        if offset + length > limit:
            raise model_error(INVALID_GLB)
        stride = descriptor.get("byteStride")
        if stride is not None:
            stride = _number(stride, 4, 252)
            if stride % 4 != 0:
                raise model_error(INVALID_GLB)
        views.append((offset, length, stride))
    return views


def _accessor_views(
    descriptors: list[dict],
    views: list[tuple[int, int, int | None]],
    issues: list[str],
):
    accessors = []
    total = 0
    largest_count = 0
    for descriptor in descriptors:
        if "sparse" in descriptor:
            raise model_error("请将稀疏网格转为普通顶点后重新导出 GLB。")
        kind = descriptor.get("type")
        component = descriptor.get("componentType")
        if component not in COMPONENTS or kind not in COMPONENTS_PER_VALUE:
            raise model_error(INVALID_GLB)
        value = struct.Struct("<" + COMPONENTS[component] * COMPONENTS_PER_VALUE[kind])
        offset, length, stride = _entry(views, descriptor.get("bufferView"))
        start = _number(descriptor.get("byteOffset", 0), 0, length)
        count = _number(descriptor.get("count"), 1, length)
        total += count * value.size
        largest_count = max(largest_count, count)
        step = stride or value.size
        alignment = struct.calcsize("<" + COMPONENTS[component])
        if step < value.size:
            raise model_error(INVALID_GLB)
        if (offset + start) % alignment != 0:
            raise model_error(INVALID_GLB)
        if step % alignment != 0:
            raise model_error(INVALID_GLB)
        if start + (count - 1) * step + value.size > length:
            raise model_error(INVALID_GLB)
        accessors.append((component, kind, count, value, offset + start, step))
    if largest_count > MAX_TRIANGLES * 3:
        issues.append(f"单组顶点或索引 {largest_count:,} 个（上限 {MAX_TRIANGLES * 3:,} 个）。{_SIMPLIFY_MESH}")
    if total > MAX_ATTRIBUTE_BYTES:
        issues.append(
            f"解码后的网格数据 {total:,} 字节（上限 {MAX_ATTRIBUTE_BYTES:,} 字节）。{_SIMPLIFY_MESH}"
        )
    return accessors


def _mesh_triangles(
    tables: dict[str, list[dict]],
    accessors: list,
    binary: bytes,
    issues: list[str],
) -> list[int]:
    counts: list[int] = []
    total_parts = 0
    for mesh in tables["meshes"]:
        mesh_triangles = 0
        primitives = mesh.get("primitives", [])
        for primitive in primitives:
            total_parts += 1
            if primitive.get("mode", 4) != 4:
                raise model_error("只支持静态三角网格。")
            attributes = primitive.get("attributes")
            if not isinstance(attributes, dict) or "POSITION" not in attributes:
                raise model_error(INVALID_GLB)
            position_index = attributes.get("POSITION")
            pos_component, pos_kind, pos_count, _, _, _ = _entry(accessors, position_index)
            if pos_kind != "VEC3" or pos_component != 5126:
                raise model_error("请将模型导出为普通浮点顶点。")
            for attribute, accessor_index in attributes.items():
                if not isinstance(attribute, str):
                    raise model_error(INVALID_GLB)
                _entry(accessors, accessor_index)
            indices = primitive.get("indices")
            if indices is None:
                if pos_count % 3 != 0:
                    raise model_error(INVALID_GLB)
                triangles = pos_count // 3
            else:
                idx_component, idx_kind, idx_count, idx_value, idx_offset, idx_step = _entry(accessors, indices)
                if idx_kind != "SCALAR" or idx_component not in INDEX_COMPONENTS:
                    raise model_error(INVALID_GLB)
                if idx_count % 3 != 0:
                    raise model_error(INVALID_GLB)
                for index in range(idx_count):
                    (vertex_index,) = idx_value.unpack_from(binary, idx_offset + index * idx_step)
                    if vertex_index >= pos_count:
                        raise model_error("模型索引超出顶点范围。")
                triangles = idx_count // 3
            mesh_triangles += triangles
        counts.append(mesh_triangles)
    if total_parts > MAX_PRIMITIVES:
        raise model_error(f"网格 {total_parts:,} 项（上限 {MAX_PRIMITIVES:,} 项）。{_MERGE_PARTS}")
    return counts


def _scene_triangles(
    nodes: list[dict],
    scenes: list[dict],
    default_index: object,
    counts: list[int],
) -> tuple[int, int]:
    default = _entry(scenes, default_index)
    for node in nodes:
        if {"skin", "camera", "weights"}.intersection(node):
            raise model_error("只支持静态装饰网格。")
        for field, size in (("matrix", 16), ("rotation", 4), ("scale", 3), ("translation", 3)):
            if field not in node:
                continue
            values = node[field]
            if not isinstance(values, list) or len(values) != size or not all(_finite_number(value) for value in values):
                raise model_error(INVALID_GLB)
    default_count = 0
    largest_scene = 0
    for scene in scenes:
        pending = scene.get("nodes", [])
        if not isinstance(pending, list) or len(pending) > MAX_NODES:
            raise model_error(INVALID_GLB)
        pending = list(pending)
        visited: set[int] = set()
        triangles = 0
        while pending:
            index = pending.pop()
            node = _entry(nodes, index)
            if index in visited:
                raise model_error("模型节点包含环或重复挂载。")
            visited.add(index)
            if "mesh" in node:
                triangles += _entry(counts, node["mesh"])
            children = node.get("children", [])
            if not isinstance(children, list) or len(children) > MAX_NODES:
                raise model_error(INVALID_GLB)
            pending.extend(children)
        largest_scene = max(largest_scene, triangles)
        if scene is default:
            default_count = triangles
    if default_count <= 0:
        raise model_error("GLB 默认场景没有可摆放的网格。")
    return default_count, largest_scene


def _png_dimensions(data: bytes) -> tuple[int, int] | None:
    """从 PNG 的 IHDR 读宽高（签名 8 + 长度 4 + 类型 4，宽高紧随其后）。"""
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    width, height = struct.unpack_from(">II", data, 16)
    return (width, height) if width and height else None


def _jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    """遍历 JPEG 的段，在 SOF0-SOF15（除 DHT/JPG/DAC）里读宽高。"""
    if len(data) < 4 or not data.startswith(b"\xff\xd8"):
        return None
    offset = 2
    while offset + 9 <= len(data):
        if data[offset] != 0xFF:
            offset += 1
            continue
        marker = data[offset + 1]
        # SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15 都带尺寸。
        if marker in {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}:
            height, width = struct.unpack_from(">HH", data, offset + 5)
            return (width, height) if width and height else None
        if marker in {0xD8, 0xD9} or 0xD0 <= marker <= 0xD7:
            offset += 2
            continue
        segment_length = struct.unpack_from(">H", data, offset + 2)[0]
        if segment_length < 2:
            return None
        offset += 2 + segment_length
    return None


def image_dimensions(data: bytes) -> tuple[int, int] | None:
    """内嵌贴图的宽高；不是 PNG/JPEG 或数据截断时返回 ``None``。"""
    return _png_dimensions(data) or _jpeg_dimensions(data)


def _validate_images(
    images: list[dict],
    views: list[tuple[int, int, int | None]],
    binary: bytes,
    issues: list[str],
) -> int:
    # 延迟导入：Pillow 只在真正校验带贴图的 GLB 时加载。
    from PIL import Image

    total = 0
    largest_side = 0
    for image in images:
        if "uri" in image:
            raise model_error("贴图必须内嵌为 PNG 或 JPEG。")
        mime = image.get("mimeType")
        if mime not in ALLOWED_IMAGE_MIMES:
            raise model_error("贴图必须内嵌为 PNG 或 JPEG。")
        offset, length, stride = _entry(views, image.get("bufferView"))
        if stride is not None:
            raise model_error(INVALID_GLB)
        data = binary[offset : offset + length]
        if not data:
            raise model_error("GLB 内嵌贴图无法解码。")
        try:
            with Image.open(io.BytesIO(data), formats=["PNG", "JPEG"]) as decoded:
                width, height = decoded.size
                mimetype = decoded.get_format_mimetype()
                frames = getattr(decoded, "n_frames", 1)
                if width <= 0 or height <= 0:
                    raise model_error("GLB 内嵌贴图无法解码。")
                if frames != 1:
                    raise model_error("请使用静态 PNG 或 JPEG 贴图。")
                if mimetype != mime:
                    raise model_error("贴图格式与声明的类型不一致。")
                total += width * height
                largest_side = max(largest_side, width, height)
                if not issues and largest_side <= MAX_IMAGE_SIDE and total <= MAX_IMAGE_PIXELS:
                    decoded.load()
        except Exception as error:
            from ...platform.core.http.errors import BusinessException

            if isinstance(error, BusinessException):
                raise
            raise model_error("GLB 内嵌贴图无法解码。") from error
    if largest_side > MAX_IMAGE_SIDE:
        issues.append(f"最长贴图边 {largest_side:,} 像素（上限 {MAX_IMAGE_SIDE:,} 像素）。{_RESIZE_IMAGES}")
    if total > MAX_IMAGE_PIXELS:
        issues.append(
            f"贴图总像素 {total:,} 像素（上限 {MAX_IMAGE_PIXELS:,} 像素）。{_RESIZE_IMAGES}"
        )
    return total


def _validate_float_values(accessors: list, binary: bytes) -> None:
    for component, _kind, count, value, offset, step in accessors:
        if component != 5126:
            continue
        for index in range(count):
            values = value.unpack_from(binary, offset + index * step)
            if not all(math.isfinite(item) for item in values):
                raise model_error("模型包含无效的顶点数据（非有限数值）。")


def validate_glb(buffer: bytes, *, max_bytes: int) -> GlbSummary:
    """校验一份 GLB，通过则返回摘要；不通过抛 :class:`BusinessException`（422/413）。"""
    if not buffer:
        raise model_error("文件为空，请重新选择模型。")
    if len(buffer) > max_bytes:
        raise model_too_large_error(max_bytes)
    gltf, bin_payload = _parse_container(buffer)
    asset = gltf.get("asset", {})
    if not isinstance(asset, dict) or str(asset.get("version") or "") != "2.0":
        raise model_error("只支持 glTF 2.0 资源。")
    if any(gltf.get(key) for key in ("animations", "skins", "cameras")):
        raise model_error("只支持静态装饰 GLB。")

    tables = _model_tables(gltf)
    issues: list[str] = []
    _validate_extensions(gltf, tables["materials"])
    _validate_texture_links(tables)

    views = _geometry_views(tables, bin_payload)
    accessors = _accessor_views(tables["accessors"], views, issues)
    counts = _mesh_triangles(tables, accessors, bin_payload, issues)
    default_index = gltf.get("scene", 0)
    triangles, largest_scene = _scene_triangles(
        tables["nodes"],
        tables["scenes"],
        default_index,
        counts,
    )
    total_triangles = max(sum(counts), largest_scene)
    if total_triangles > MAX_TRIANGLES:
        issues.append(f"三角面 {total_triangles:,} 个（上限 {MAX_TRIANGLES:,} 个）。{_SIMPLIFY_MESH}")
    image_pixels = _validate_images(tables["images"], views, bin_payload, issues) if tables["images"] else 0
    if issues:
        raise model_error("\n".join(issues))
    _validate_float_values(accessors, bin_payload)

    extensions_used = gltf.get("extensionsUsed") or []
    unknown_extensions = (
        tuple(
            sorted(
                {
                    str(name)
                    for name in extensions_used
                    if isinstance(name, str) and name not in SUPPORTED_EXTENSIONS
                }
            )
        )
        if isinstance(extensions_used, list)
        else ()
    )
    return GlbSummary(
        triangles=triangles,
        nodes=len(tables["nodes"]),
        meshes=len(tables["meshes"]),
        images=len(tables["images"]),
        image_pixels=image_pixels,
        unknown_extensions=unknown_extensions,
    )
