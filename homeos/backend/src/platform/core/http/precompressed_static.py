"""预压缩静态产物直出（构建期 sidecar）。

实现已收口到 ``homeos_shared.precompressed_static``（商店后端同样需要这份逻辑，
两份逐字相同的实现只会漂移）。本模块保留原来的导入路径，既有调用点与测试不用改。
"""

from __future__ import annotations

from homeos_shared.precompressed_static import PrecompressedStaticFiles, fresh_sidecar, sidecar_paths

__all__ = ["PrecompressedStaticFiles", "fresh_sidecar", "sidecar_paths"]
