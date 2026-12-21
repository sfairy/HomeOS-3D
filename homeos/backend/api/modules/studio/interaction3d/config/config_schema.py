"""配置分区校验：appearance / core / devices / environment / lights / security 六域合一。

拆分时六个域各自成文件，但它们**只被同一批判定使用**（由 `config_diagnostics.py` 统一导入），且共享同一批原语：
`IDENTITY_FIELDS` 与 `WIDGET_TEXT_FIELDS` 此前在 devices / environment 两个文件里
各存一份**完全相同**的定义 —— 合并后收为一处，语义不变。

每域的分节注释保留，便于按域检索。
"""

from __future__ import annotations

import re

#: 可分页的六个页面键。
PAGE_KEYS = frozenset({'light', 'vacuum', 'devices', 'overview', 'security', 'environment'})
#: 分页行为可覆盖的字段（也是全局行为字段）。
BEHAVIOR_FIELDS = frozenset(
    {'autoRotate', 'interaction', 'idleExitFocus', 'idleHideIcons', 'hideIconsWhileRotating'}
)
#: 弹窗/导航放置字段。
PLACEMENT_FIELDS = frozenset({'x', 'y', 'scale'})

#: 导航放置额外支持字号（px，与前端输入框 min/max 一致）。
NAVIGATION_PLACEMENT_FIELDS = PLACEMENT_FIELDS | {'fontSize'}
NAVIGATION_FONT_SIZE_RANGE = (8.0, 48.0)

#: 弹窗放置的**额外**字段：`custom` 显式标记「自定义大小与位置」，`maxHeight` 是面板最大高度占画布的百分比（内容超出时面板内部滚动）。前端 `bridge/editor.ts` 一直是把这两个键一起写进来的，这里不收就等于「一勾选就 422」。
POPUP_PLACEMENT_FIELDS = PLACEMENT_FIELDS | {'custom', 'maxHeight'}

#: 弹窗缩放区间。上游校验器给到 0.5–10（前端滑杆实际只到 200%），按上游口径放行，避免「前端将来放宽」时后端成为唯一的失败点。
POPUP_SCALE_RANGE = (0.5, 10.0)

#: 面板最大高度占画布的百分比区间（与前端滑杆 min/max 一致）。
POPUP_MAX_HEIGHT_RANGE = (30.0, 95.0)
#: 单设备弹窗位置覆盖（`popupLayout.devices`）的条目上限，防止异常大对象落库。
MAX_POPUP_DEVICE_OVERRIDES = 512
#: 顶部导航偏移上限。
MAX_NAVIGATION_OFFSET = 300
#: 楼层字典上限（编号与相机共用）。
MAX_FLOORS = 128
#: 灯光区域覆盖条数上限、键长度上限。
MAX_LIGHT_REGIONS = 1024
MAX_REGION_KEY_LENGTH = 2048
#: 灯光区域必填边界与可选字段。
REGION_BOUNDS: dict[str, tuple[float, float]] = {
    'width': (0.5, 20),
    'depth': (0.5, 20),
    'rotation': (-180, 180),
    'softness': (0.05, 1),
}
REGION_REQUIRED_FIELDS = frozenset({*REGION_BOUNDS, 'shape'})
REGION_OPTIONAL_FIELDS = frozenset(
    {
        'offsetX',
        'offsetZ',
        'heightMax',
        'heightMin',
        'heightAbove',
        'heightBelow',
        'moveCenterEnabled',
    }
)
REGION_SHAPES = ('circle', 'square', 'ellipse', 'strip')
#: 背景与场景风格枚举。
LAYOUT_MODES = ('fill', 'free')
BACKGROUND_THEMES = ('dots', 'grid', 'contours', 'warm-dusk', 'warm-sunlight')
SCENE_STYLES = ('default', 'warm-wood', 'natural-wood')
#: 材质主题 id（`mtheme:<32 hex>`）；与 `panel.schema.MATERIAL_THEME_ID` 同口径。
MATERIAL_THEME_ID = re.compile(r'mtheme:[0-9a-f]{32}')
