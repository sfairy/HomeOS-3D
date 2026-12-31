"""仪表盘文档的 pydantic 结构定义与整体校验。 模型的字段名用 snake_case，别名（alias）用前端的 camelCase： 入库与网络传输一律走别名，内部代码读写属性名，两边互不干扰。"""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .action_rules import valid_action_data
from .page_background import validate_page_backgrounds
from ....platform.entity.ids import valid_entity_id, valid_ha_entity_id
from ....platform.filesystem.fonts import valid_font_selection

IDENTIFIER = re.compile("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$")

#: ``more-info`` 动作的弹窗来源枚举（只有面板 schema 用它，故随 schema 同住）。
POPUP_SOURCES = frozenset({"custom", "entity", "current"})

#: 情景弹窗（``controlMode='scene'``）最多容纳的条目数。再多就不该用弹窗，该用整页控件。
MAX_SCENE_POPUP_ITEMS = 80


class ExtensibleModel(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)


class CanvasBackground(ExtensibleModel):
    type: Literal["color", "asset", "none"] = "color"
    color: str | None = "#10151a"
    asset_id: str | None = Field(default=None, alias="assetId")


class Canvas(ExtensibleModel):
    width: int = Field(default=2778, ge=320, le=7680)
    height: int = Field(default=1940, ge=240, le=4320)
    scale_mode: Literal["contain", "cover", "stretch"] = Field(default="contain", alias="scaleMode")
    component_scale: float = Field(default=1, alias="componentScale", gt=0, le=256)
    popup_scale: float = Field(default=1, alias="popupScale", gt=0, le=256)
    resize_base_width: float | None = Field(default=None, alias="resizeBaseWidth", ge=320, le=7680)
    resize_base_height: float | None = Field(default=None, alias="resizeBaseHeight", ge=240, le=4320)
    resize_content_scale: float | None = Field(default=None, alias="resizeContentScale", gt=0, le=256)
    background: CanvasBackground = Field(default_factory=CanvasBackground)


class DashboardFonts(BaseModel):
    """仪表盘全局字体：中文与英文/数字分开选；``device`` 即系统字体栈。"""

    model_config = ConfigDict(extra="forbid")

    chinese: str = "device"
    latin: str = "device"

    @model_validator(mode="after")
    def validate_choices(self) -> DashboardFonts:
        if not valid_font_selection(self.chinese, latin=False) or not valid_font_selection(self.latin, latin=True):
            raise ValueError("字体选择无效。")
        return self


class Theme(ExtensibleModel):
    fonts: DashboardFonts | None = None
    name: str = Field(default="dashboard-v1-dark", min_length=1, max_length=128)
    variables: dict[str, str | int | float] = Field(default_factory=dict)


class TemplateReference(ExtensibleModel):
    template_id: str = Field(alias="templateId", min_length=1, max_length=128)
    version: int = Field(default=1, ge=1)

    @model_validator(mode="after")
    def validate_ids(self) -> TemplateReference:
        if not IDENTIFIER.fullmatch(self.template_id):
            raise ValueError("控件或弹窗模板来源无效。")
        return self


class Position(ExtensibleModel):
    x: float = 0
    y: float = 0
    width: float = Field(default=100, gt=0)
    height: float = Field(default=100, gt=0)
    rotation: float = Field(default=0, ge=-360, le=360)
    z_index: int = Field(default=1, alias="zIndex", ge=-10000, le=10000)


class EntityBinding(ExtensibleModel):
    entity_id: str | None = Field(default=None, alias="entityId", max_length=255)
    attribute: str | None = Field(default=None, max_length=128)
    required: bool = False

    @model_validator(mode="after")
    def validate_entity_id(self) -> EntityBinding:
        if self.entity_id and not valid_entity_id(self.entity_id):
            raise ValueError(f"无效实体 ID：{self.entity_id}")
        return self


class ScriptTarget(BaseModel):
    """独立动作的脚本目标：只接受 `script.*` 实体。"""

    model_config = ConfigDict(extra="forbid")

    entity_id: str = Field(alias="entityId", pattern=r"^script\.[a-z0-9_]+$", max_length=255)


class IndependentTarget(BaseModel):
    """独立动作的非脚本目标：实体 + 操作 + 严格参数。"""

    model_config = ConfigDict(extra="forbid")

    entity_id: str = Field(alias="entityId", max_length=255)
    operation: str
    data: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_target(self) -> IndependentTarget:
        domain = self.entity_id.partition(".")[0]
        if not valid_ha_entity_id(self.entity_id) or not valid_action_data(domain, self.operation, self.data):
            raise ValueError("实体不支持此操作或动作参数无效。")
        return self


class GestureOwner(ExtensibleModel):
    """控件 / 情景项的点按、双击、长按独立动作。"""

    script_actions: dict[Literal["tap", "doubleTap", "hold"], ScriptTarget] = Field(
        default_factory=dict, alias="scriptActions", exclude_if=lambda value: not value
    )
    independent_actions: dict[Literal["tap", "doubleTap", "hold"], IndependentTarget] = Field(
        default_factory=dict, alias="independentActions", exclude_if=lambda value: not value
    )

    @model_validator(mode="after")
    def validate_gestures(self) -> GestureOwner:
        if self.independent_actions.keys() & self.script_actions.keys():
            raise ValueError("每个手势只能指定一个独立动作。")
        return self


class ScenePopupItem(GestureOwner):
    """情景弹窗里的一条控件。

    兼容两种形态：1.0.1 的 `type/bindings/properties` 条目，以及早期的
    `entityId/mode` 条目。约束：最多 80 条、标题 ≤128、必须绑定实体。
    """

    id: str = Field(min_length=1, max_length=128)
    entity_id: str | None = Field(default=None, alias="entityId", min_length=1, max_length=255)
    label: str | None = Field(default=None, max_length=128)
    mode: Literal["toggle", "switch", "number", "select", "button"] | None = None
    icon: str | None = Field(default=None, max_length=128)
    type: Literal["scene-mode"] = "scene-mode"
    bindings: dict[str, EntityBinding] = Field(default_factory=dict)
    properties: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_item(self) -> ScenePopupItem:
        if not IDENTIFIER.fullmatch(self.id):
            raise ValueError("情景项 ID 无效。")
        if self.mode is not None and self.mode not in ("toggle", "switch", "number", "select", "button"):
            raise ValueError("情景项控制模式无效。")
        control_mode = self.properties.get("controlMode", "scene")
        if not isinstance(control_mode, str) or control_mode not in ("scene", "switch"):
            raise ValueError("情景项控制模式无效。")
        if self.properties.get("popupEnabled") or "popupItems" in self.properties:
            raise ValueError("情景项不支持嵌套弹窗。")
        bound_entity = self.bindings.get("entity")
        if bound_entity is not None and bound_entity.entity_id:
            if not valid_ha_entity_id(bound_entity.entity_id) and not bound_entity.entity_id.startswith("virtual."):
                raise ValueError("情景项必须绑定 Home Assistant 实体。")
        if self.entity_id is not None:
            if not self.entity_id.startswith("virtual.") and not valid_ha_entity_id(self.entity_id):
                raise ValueError("情景项必须绑定 Home Assistant 实体。")
        return self


class ComponentAction(ExtensibleModel):
    type: Literal["none", "toggle", "more-info", "navigate"] = "none"
    target: str | None = Field(default=None, max_length=255)
    domain: str | None = Field(default=None, max_length=64)
    service: str | None = Field(default=None, max_length=64)
    data: dict[str, Any] = Field(default_factory=dict)
    # 控件模式：``scene`` 表示这是一组情景按钮，点开走情景弹窗而不是单实体详情。
    control_mode: Literal["scene-mode"] | None = Field(default=None, alias="controlMode")
    popup_enabled: bool = Field(default=False, alias="popupEnabled")
    popup_items: list[ScenePopupItem] = Field(default_factory=list, alias="popupItems")

    @model_validator(mode="after")
    def validate_scene_popup(self) -> ComponentAction:
        if len(self.popup_items) > MAX_SCENE_POPUP_ITEMS:
            raise ValueError(f"情景弹窗最多 {MAX_SCENE_POPUP_ITEMS} 项。")
        ids = [item.id for item in self.popup_items]
        if len(ids) != len(set(ids)):
            raise ValueError("情景弹窗条目的 ID 不能重复。")
        # 情景弹窗不允许嵌套弹窗：item 上没有 popup 字段，但 ``data`` 是自由的，顺手挡住把整份 action 塞进 data 的写法，避免运行期无限递归。
        if isinstance(self.data, dict) and "popupItems" in self.data:
            raise ValueError("情景弹窗不支持嵌套弹窗。")
        return self


class CustomPopupLayout(ExtensibleModel):
    rows: Literal[2, 3] = 3
    columns: int = Field(default=3, ge=1, le=24)
    width: int = Field(default=840, ge=360, le=1920)
    height: int = Field(default=520, ge=240, le=1440)


class CustomPopupPage(BaseModel):
    """分页组合弹窗的一页。"""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)

    @field_validator("id")
    @classmethod
    def validate_id(cls, value: str) -> str:
        if not IDENTIFIER.fullmatch(value):
            raise ValueError("组合弹窗的页面 ID 无效。")
        return value

    @field_validator("name")
    @classmethod
    def trim_name(cls, value: str) -> str:
        name = value.strip()
        if not 1 <= len(name) <= 32:
            raise ValueError("组合弹窗的页面名称应为 1 至 32 个字符。")
        return name


class CustomPopupModule(ExtensibleModel):
    page_id: str | None = Field(
        default=None, alias="pageId", min_length=1, max_length=128, exclude_if=lambda value: value is None
    )
    id: str = Field(min_length=1, max_length=128)
    type: Literal[
        "light",
        "climate",
        "air-purifier",
        "water-heater",
        "media-player",
        "electric-bed",
        "switch",
        "cover",
        "camera",
        "line-chart",
        "generic",
    ] = "generic"
    entity_id: str = Field(alias="entityId", min_length=3, max_length=255)
    title: str | None = Field(default=None, max_length=128)
    x: int = Field(default=0, ge=0, le=23)
    y: int = Field(default=0, ge=0, le=7)
    width: int = Field(default=1, ge=1, le=24)
    height: int = Field(default=1, ge=1, le=8)

    @property
    def column_span(self) -> int:
        properties = getattr(self, "properties", None)
        device_type = properties.get("deviceType") if isinstance(properties, dict) else None
        if device_type == "electric-bed":
            return 2
        return 2 if self.type in WIDE_POPUP_MODULE_TYPES else 1

    @model_validator(mode="after")
    def validate_module(self) -> CustomPopupModule:
        if not IDENTIFIER.fullmatch(self.id):
            raise ValueError(f"无效弹窗模块 ID：{self.id}")
        if not valid_ha_entity_id(self.entity_id):
            raise ValueError(f"无效实体 ID：{self.entity_id}")
        return self


#: 跨两列的弹窗模块类型（与前端 `popupModuleColumnSpan` 同一口径）。
WIDE_POPUP_MODULE_TYPES = frozenset(
    {"camera", "climate", "line-chart", "air-purifier", "electric-bed", "media-player", "water-heater"}
)


class CustomPopup(ExtensibleModel):
    pages: list[CustomPopupPage] | None = Field(default=None, exclude_if=lambda value: value is None)
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    layout: CustomPopupLayout = Field(default_factory=CustomPopupLayout)
    modules: list[CustomPopupModule] = Field(default_factory=list)
    template_ref: TemplateReference | None = Field(default=None, alias="templateRef")

    @model_validator(mode="after")
    def validate_popup(self) -> CustomPopup:
        if not IDENTIFIER.fullmatch(self.id):
            raise ValueError(f"无效组合弹窗 ID：{self.id}")
        module_ids = [module.id for module in self.modules]
        if len(module_ids) != len(set(module_ids)):
            raise ValueError(f"组合弹窗 {self.name} 的模块 ID 不能重复。")
        if "pages" not in self.model_fields_set:
            if any(module.page_id is not None for module in self.modules):
                raise ValueError("弹窗模块指定了页面，但组合弹窗未定义页面。")
            return self
        if not self.pages:
            raise ValueError("组合弹窗至少保留一页。")
        if self.layout.columns not in (2, 3, 4):
            raise ValueError("分页组合弹窗应使用 2 至 4 列。")
        page_ids = [page.id for page in self.pages]
        if len(set(page_ids)) != len(self.pages):
            raise ValueError("组合弹窗内的页面 ID 不能重复。")
        remaining: dict[str, list[int]] = {page_id: [self.layout.columns] * 3 for page_id in page_ids}
        for module in self.modules:
            if module.page_id not in remaining:
                raise ValueError(f"弹窗模块 {module.id} 未指定有效页面。")
            rows = remaining[module.page_id]
            width = module.column_span
            packed = False
            for index, available in enumerate(rows):
                if available >= width:
                    rows[index] -= width
                    packed = True
                    break
            if not packed:
                raise ValueError(f"组合弹窗 {self.name} 的单页布局超过 3 行。")
        return self


class PanelComponent(GestureOwner):
    id: str = Field(min_length=1, max_length=128)
    type: str = Field(min_length=1, max_length=128)
    component_version: int = Field(default=1, alias="componentVersion", ge=1)
    template_ref: TemplateReference | None = Field(default=None, alias="templateRef")
    position: Position = Field(default_factory=Position)
    bindings: dict[str, EntityBinding] = Field(default_factory=dict)
    properties: dict[str, Any] = Field(default_factory=dict)
    style: dict[str, Any] = Field(default_factory=dict)
    actions: dict[str, ComponentAction] = Field(default_factory=dict)
    children: list[PanelComponent] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_id(self) -> PanelComponent:
        if not IDENTIFIER.fullmatch(self.id):
            raise ValueError(f"无效组件 ID：{self.id}")
        if (self.script_actions or self.independent_actions) and self.type in frozenset({"group", "interaction3d"}):
            raise ValueError("独立动作仅支持 2D 控件。")
        validate_component_properties(self)
        return self


#: 材质主题 id（与 `domains.studio3d.material_themes.THEME_ID` 同口径）。
MATERIAL_THEME_ID = re.compile(r"^mtheme:[0-9a-f]{32}$")


def validate_component_properties(component: PanelComponent) -> None:
    """组件属性的**形状**校验。

    只校验少数「后端一定知道语义」的字段，其余保持自由 dict：组件属性由前端模板定义，
    后端硬编码全部 schema 会让模板演进必须同时发后端版本。目前只管两处：

    - ``materialThemeId``（3D / 户型图导图共用）：必须是合法 `mtheme:` 或 `null`；
    - ``time`` / ``date`` 组件的 ``calendarEnabled``：必须是布尔。
    """
    properties = component.properties or {}
    theme_id = properties.get("materialThemeId")
    if theme_id is not None and (not isinstance(theme_id, str) or not MATERIAL_THEME_ID.match(theme_id)):
        raise ValueError(f"无效材质主题 ID：{theme_id}")
    if component.type in frozenset({"time", "date"}):
        calendar_enabled = properties.get("calendarEnabled")
        if calendar_enabled is not None and not isinstance(calendar_enabled, bool):
            raise ValueError("时间或日期组件的 calendarEnabled 必须是布尔值")
    if component.type == "scene-mode":
        if "popupEnabled" in properties and type(properties["popupEnabled"]) is not bool:
            raise ValueError("情景弹窗开关必须为布尔值。")
        if "popupTitle" in properties:
            popup_title = properties["popupTitle"]
            if not isinstance(popup_title, str) or len(popup_title) > 128:
                raise ValueError("情景弹窗标题不能超过 128 个字符。")
        items = properties.get("popupItems", [])
        if not isinstance(items, list) or len(items) > MAX_SCENE_POPUP_ITEMS:
            raise ValueError("情景弹窗最多支持 80 个情景项。")
        validated = [ScenePopupItem.model_validate(item) for item in items]
        if len({item.id for item in validated}) != len(validated):
            raise ValueError("情景弹窗中的情景项 ID 不能重复。")


class PanelPage(ExtensibleModel):
    id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    path: str = Field(min_length=1, max_length=128)
    shared_component_ids: list[str] = Field(default_factory=list, alias="sharedComponentIds")
    components: list[PanelComponent] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_identifiers(self) -> PanelPage:
        if not IDENTIFIER.fullmatch(self.id) or not IDENTIFIER.fullmatch(self.path):
            raise ValueError(f"无效页面 ID 或路径：{self.id}/{self.path}")
        return self


class DayNight(ExtensibleModel):
    schema_version: Literal[1] = Field(default=1, alias="schemaVersion")
    enabled: bool = False
    mode: Literal["sun", "schedule"] = "sun"
    base_phase: Literal["day", "night"] = Field(default="night", alias="basePhase")
    day_start: str = Field(default="07:00", alias="dayStart")
    night_start: str = Field(default="19:00", alias="nightStart")

    @model_validator(mode="after")
    def validate_times(self) -> DayNight:
        pattern = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
        if not pattern.fullmatch(self.day_start) or not pattern.fullmatch(self.night_start):
            raise ValueError("日夜切换时间必须是 HH:MM。")
        if self.day_start == self.night_start:
            raise ValueError("白天与夜间起始时间不能相同。")
        return self


class Screensaver(BaseModel):
    """仪表盘闲置屏保配置（上游 1.0.2）。字段名 snake_case，传输一律 camelCase。"""

    model_config = ConfigDict(extra="forbid", populate_by_name=True, strict=True)

    schema_version: Literal[1] = Field(default=1, alias="schemaVersion")
    enabled: bool = False
    idle_minutes: Literal[1, 3, 5, 10, 15, 30] = Field(default=5, alias="idleMinutes")
    style: Literal["simple", "silk", "flip", "arrival"] = "simple"
    palette: Literal["dusk", "aurora", "dawn", "moon"] = "dusk"
    motion: bool = True
    scene: Literal["city", "cabin"] = "city"


class PanelDocument(ExtensibleModel):
    schema_version: Literal[1] = Field(default=1, alias="schemaVersion")
    project_id: str = Field(alias="projectId", min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    sound_enabled: bool = Field(default=True, alias="soundEnabled")
    default_page_path: str | None = Field(default=None, alias="defaultPagePath", max_length=128)
    canvas: Canvas = Field(default_factory=Canvas)
    theme: Theme = Field(default_factory=Theme)
    shared_components: list[PanelComponent] = Field(default_factory=list, alias="sharedComponents")
    custom_popups: list[CustomPopup] = Field(default_factory=list, alias="customPopups")
    pages: list[PanelPage] = Field(default_factory=list)
    day_night: DayNight | None = Field(default=None, alias="dayNight")
    screensaver: Screensaver | None = Field(default=None, alias="screensaver")
    popup_theme: Literal["auto", "default", "warm-wood", "natural-wood"] | None = Field(
        default=None, alias="popupTheme"
    )

    @model_validator(mode="after")
    def validate_structure(self) -> PanelDocument:
        # 深度护栏：``walk`` 是裸递归，深嵌套文档会在 pydantic 之前就 RecursionError，冒成 500（保存 / 复制 / 素材删除都会 500）。超限按「结构非法」拒绝。
        max_component_depth = 32

        def walk(items: list[PanelComponent], depth: int = 0):
            if depth > max_component_depth:
                raise ValueError(f"组件嵌套层级超过上限（{max_component_depth}）。")
            for item in items:
                yield item
                yield from walk(item.children, depth + 1)

        page_ids = [page.id for page in self.pages]
        page_paths = [page.path for page in self.pages]
        if len(page_ids) != len(set(page_ids)):
            raise ValueError("页面 ID 不能重复。")
        if len(page_paths) != len(set(page_paths)):
            raise ValueError("页面路径不能重复。")
        popup_ids = [popup.id for popup in self.custom_popups]
        if len(popup_ids) != len(set(popup_ids)):
            raise ValueError("组合弹窗 ID 不能重复。")
        all_components = list(walk(self.shared_components))
        for page in self.pages:
            all_components.extend(walk(page.components))
            if len(page.shared_component_ids) != len(set(page.shared_component_ids)):
                raise ValueError(f"页面 {page.path} 的共享组件引用不能重复。")
            missing_shared = set(page.shared_component_ids) - {item.id for item in self.shared_components}
            if missing_shared:
                raise ValueError(f"页面 {page.path} 引用了不存在的共享组件。")
        component_ids = [item.id for item in all_components]
        if len(component_ids) != len(set(component_ids)):
            raise ValueError("组件 ID 必须在项目内唯一。")
        for component in all_components:
            for action in component.actions.values():
                if action.type == "navigate" and action.target not in page_paths:
                    raise ValueError(f"组件 {component.id} 跳转到了不存在的页面。")
                if action.type == "more-info":
                    popup_source = action.data.get("popupSource", "current")
                    if popup_source not in POPUP_SOURCES:
                        raise ValueError(f"组件 {component.id} 使用了无效的弹窗来源。")
                    if popup_source == "entity":
                        entity_id = action.data.get("entityId")
                        if not isinstance(entity_id, str) or not valid_ha_entity_id(entity_id):
                            raise ValueError(f"组件 {component.id} 的弹窗目标实体无效。")
                    if popup_source == "custom":
                        if action.data.get("popupId") not in popup_ids:
                            raise ValueError(f"组件 {component.id} 打开了不存在的组合弹窗。")
        # 默认页必须存在：此前只限长度，指向已删除页面时展示端会落到空白页，而 ``navigate`` 目标是被严格校验的 —— 两个字段同一语义不该两套口径。
        if self.default_page_path and self.default_page_path not in page_paths:
            raise ValueError(f"默认页面 {self.default_page_path} 不存在。")
        # 页面背景：只能放在页面或共享组件顶层，取值只认三条枚举/静态规则（见 panel/page_background.py）。
        validate_page_backgrounds(pages=self.pages, shared_components=self.shared_components, walk=walk)
        return self


def validate_panel_document(value: dict[str, Any]) -> dict[str, Any]:
    from ....platform.config.json_validation import require_finite_json_value

    require_finite_json_value(value)
    document = PanelDocument.model_validate(value)
    return document.model_dump(mode="json", by_alias=True, exclude_none=True)
