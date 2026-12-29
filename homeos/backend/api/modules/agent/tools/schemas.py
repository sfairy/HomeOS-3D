"""智能管家 LLM 工具 schema（纯数据）。

自动化族与草案的 schema 原本另拆一个文件，但它只有本文件一个消费者，
并回来后是 931 行纯字面量 —— 不到本仓最大文件的七分之一，不值得再多一跳。
"""

from __future__ import annotations

from functools import cache

from ..providers.llm_provider_interface import LlmToolSchema


# 自动化族
def _automation_draft_schemas() -> list[LlmToolSchema]:
    """自动化草案（Phase 1）：发现 / 创建 / 修订 / 读取。"""
    return [
        LlmToolSchema(
            name="automation_discover",
            description=(
                "列出已有自动化：HA 的 automation.*、本机计划任务与家规。"
                "在用户说「新建一个自动化」前先查重，避免重复规则。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "sources": {
                        "type": "array",
                        "items": {"type": "string", "enum": ["ha", "aura"]},
                        "description": "要查询的来源，缺省为全部",
                    }
                },
            },
        ),
        LlmToolSchema(
            name="automation_draft_create",
            description=(
                "生成一份自动化草案（只预览，不写入 HA、不执行）。"
                'spec 形状：{"intentSummary":"每天 22:00 关闭客厅主灯",'
                '"targets":[{"entityId":"light.living_room"}],'
                '"trigger":{"type":"time","at":"22:00"},'
                '"action":{"service":"light.turn_off"}}。'
                'targets 也接受字符串实体 ID 或设备中文名（会自动解析）；action 也可直接写 "light.turn_off"；'
                "trigger 与 triggers 等价，可为 time（at/cron/days）或 state（entityId/from/to）。"
                "动作或目标含 {{ }} 模板会被拒绝；lock / alarm_disarm / 车库门 / 燃气阀属高危，永不就绪。"
                "用户要求「每天/每周/长期自动执行」时先用本工具生成预览，再在回复里告诉用户去"
                "「设置 → 自动化与安防 → 自动化草案」查看；需要真正生效时再用 schedule_task 落地。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "spec": {
                        "type": "object",
                        "description": (
                            "自动化规范：targets / trigger（或 triggers）/ action / conditions / "
                            "forDuration / mode / timezone / intentSummary"
                        ),
                    },
                    "rawPrompt": {"type": "string", "description": "用户原话（用于审计与解释）"},
                    "sessionKey": {"type": "string", "description": "会话 key（幂等与隔离用；缺省由系统注入）"},
                    "utterance_kind": {
                        "type": "string",
                        "enum": ["RULE", "AMBIGUOUS"],
                        "description": "AMBIGUOUS 时先问「一次性还是长期规则」",
                    },
                },
                "required": ["spec"],
            },
        ),
        LlmToolSchema(
            name="automation_draft_revise",
            description="在已有草案上追加一版修改（触发条件浅合并，其余字段替换）。",
            parameters={
                "type": "object",
                "properties": {
                    "draftId": {"type": "string", "description": "草案 ID"},
                    "patch": {"type": "object", "description": "要修改的字段"},
                },
                "required": ["draftId", "patch"],
            },
        ),
        LlmToolSchema(
            name="automation_draft_get",
            description="读取草案的最新规范与预览（含冲突与盲区报告）。",
            parameters={
                "type": "object",
                "properties": {"draftId": {"type": "string", "description": "草案 ID"}},
                "required": ["draftId"],
            },
        ),
        LlmToolSchema(
            name="automation_draft_list",
            description=(
                "列出待确认的自动化草案（含 ID、状态、摘要、目标与过期时间）。"
                "用户问「有哪些自动化草案 / 刚才那个规则呢」时使用。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "limit": {"type": "integer", "description": "最多返回条数（默认 10，上限 50）"},
                    "sessionKey": {"type": "string", "description": "可选：只看指定会话"},
                },
            },
        ),
        LlmToolSchema(
            name="automation_draft_apply",
            description=(
                "把待确认草案落成一条本机计划任务（不写 HA）。"
                "只有用户明确说「就按这个执行 / 确认生成 / 正式生效」时才调用；"
                "草案包含多个目标或非时间触发时需要先 revise 拆分或改用 schedule_task。"
                "存在确定性冲突时必须带 acknowledge_conflicts=true，且要先向用户确认。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "draftId": {"type": "string", "description": "草案 ID"},
                    "acknowledge_conflicts": {
                        "type": "boolean",
                        "description": "用户已知晓并同意跳过确定性冲突警告",
                    },
                },
                "required": ["draftId"],
            },
        ),
    ]


def _automation_schemas() -> list[LlmToolSchema]:
    """自动化族：设备时序 / 主动巡检 / 诊断日志 / 家规 / 计划任务 / 联网搜索。"""
    return [
        LlmToolSchema(
            name="query_device_timeline",
            description=(
                "查询设备状态翻转时序：某设备最近何时被打开/关闭、持续多久、由谁触发"
                "（手动 App / HA 自动化 / 外部设备）。回答“空调用几小时了”“灯什么时候开的”时使用。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {
                        "type": "string",
                        "description": "设备实体 ID，如 light.living_room；与 area_id 二选一",
                    },
                    "area_id": {
                        "type": "string",
                        "description": "区域 ID 或房间名，如 客厅；按房间查全部设备的翻转记录",
                    },
                    "hours": {
                        "type": "number",
                        "description": "回溯小时数，默认 24，最大 1440",
                        "minimum": 1,
                        "maximum": 1440,
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回多少条翻转记录，默认 20，最大 100",
                        "minimum": 1,
                        "maximum": 100,
                    },
                },
            },
        ),
        LlmToolSchema(
            name="run_proactive_patrol",
            description=(
                "立即执行一次主动巡检：检查无人房间的常开设备与能耗浪费。"
                "自动关停默认关闭，只有用户开启且家规允许时才会关灯/关风扇等低危设备。"
            ),
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="query_system_logs",
            description=("查询系统诊断日志：设备离线/恢复、低电量、连接异常。回答“哪些设备掉线了”“谁电量低”时使用。"),
            parameters={
                "type": "object",
                "properties": {
                    "kind": {
                        "type": "string",
                        "description": "诊断类型过滤：设备离线 / 恢复 / 低电量 / 连接异常",
                        "enum": [
                            "DEVICE_OFFLINE",
                            "DEVICE_RECOVERED",
                            "LOW_BATTERY",
                            "CONNECTIVITY",
                        ],
                    },
                    "search": {"type": "string", "description": "按设备、区域或消息关键字过滤"},
                    "level": {
                        "type": "string",
                        "description": "日志级别过滤，如 warning / error",
                        "enum": ["info", "success", "warning", "error"],
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，默认 20，最大 50",
                        "minimum": 1,
                        "maximum": 50,
                    },
                },
            },
        ),
        LlmToolSchema(
            name="manage_user_policy",
            description=(
                "管理用户家规：创建 / 列出 / 启用停用 / 删除。家规描述“无人多久后关闭哪些设备”。"
                "创建时会检测与既有规则的冲突，冲突需用户确认后用 forceOverride 覆盖。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "create 新建 / list 列出 / toggle 启停 / delete 删除",
                        "enum": ["create", "list", "toggle", "delete"],
                    },
                    "name": {"type": "string", "description": "家规名称（create 必填）"},
                    "description": {"type": "string", "description": "家规说明"},
                    "area": {
                        "type": "string",
                        "description": "目标区域名称或 ID；留空表示全屋",
                    },
                    "domains": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "目标设备域，仅支持 light / switch / fan / climate",
                    },
                    "idle_minutes": {
                        "type": "number",
                        "description": "无人后多少分钟触发，默认 30",
                        "minimum": 1,
                        "maximum": 1440,
                    },
                    "auto_close": {
                        "type": "boolean",
                        "description": "是否自动关闭命中的低危设备，默认 false（仅提醒）",
                    },
                    "rule_id": {"type": "string", "description": "toggle / delete 时的家规 ID"},
                    "force_override": {
                        "type": "boolean",
                        "description": "检测到冲突时是否强制写入",
                    },
                },
                "required": ["action"],
            },
        ),
        LlmToolSchema(
            name="schedule_task",
            description=(
                "创建计划任务（一次性或周期）。五种动作选一种："
                "①提醒消息（顶层 message/title/channels，或 domain=\"__aura_reminder__\" + service=\"send_reminder\" + service_data.message；到点推送通知，priority 固定 normal）；"
                "②控制设备（entity_id + service）；③激活场景（scene）；"
                "④切换家庭模式（mode）；"
                "⑤定时音箱传话（domain=\"__aura_intercom__\" + service=\"announce_to_speakers\" + service_data.message/target_scope/target_room/target_member，"
                "例如“1 分钟后叫他们起床”“明天 8 点叫主卧起床”）。执行时会重新校验权限与高危拦截。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "任务名称，如「睡前关客厅灯」"},
                    "schedule_type": {
                        "type": "string",
                        "description": "ONCE（一次性）或 RECURRING（周期，默认每天）",
                        "enum": ["ONCE", "RECURRING"],
                    },
                    "delay_minutes": {
                        "type": "number",
                        "description": "一次性任务：多少分钟后执行（与 run_at 二选一）",
                        "minimum": 1,
                        "maximum": 43200,
                    },
                    "run_at": {
                        "type": "string",
                        "description": "一次性任务：执行时间，ISO 或「YYYY-MM-DD HH:MM」",
                    },
                    "time": {
                        "type": "string",
                        "description": "周期任务：每天几点执行，形如 22:00",
                    },
                    "cron": {
                        "type": "string",
                        "description": "周期任务：5 段 cron 表达式，如 0 22 * * *",
                    },
                    "entity_id": {"type": "string", "description": "要控制的设备实体 ID（或场景实体 ID）"},
                    "domain": {
                        "type": "string",
                        "description": "设备域，留空时按 entity_id 前缀推断；定时传话固定填 __aura_intercom__，纯提醒可填 __aura_reminder__",
                    },
                    "service": {
                        "type": "string",
                        "description": "服务名，如 turn_off / turn_on / set_temperature；定时传话固定填 announce_to_speakers，纯提醒填 send_reminder",
                    },
                    "service_data": {
                        "type": "object",
                        "description": "服务附加参数；定时传话传 {\"message\": \"播报内容\", \"target_scope\": \"others|all|room|member\", \"target_room\": \"可选\", \"target_member\": \"可选\"}；提醒传 {\"message\": \"提醒正文\"}（priority 一律按 normal 处理）",
                    },
                    "scene": {"type": "string", "description": "场景名称（与 entity_id + service 三选一）"},
                    "mode": {"type": "string", "description": "家庭模式名称（与上面几种动作选一种）"},
                    "message": {
                        "type": "string",
                        "description": "提醒动作：到点要推送的消息内容（1-150 字），如「该关火了」",
                    },
                    "title": {"type": "string", "description": "提醒动作：通知标题（可选，最多 120 字）"},
                    "channels": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "提醒动作：投递渠道子集（in_app/socket/webpush/wecom/email），不填走默认通道",
                    },
                    "expected_state": {
                        "type": "string",
                        "description": "可选前置状态：设备已是该状态时跳过本次执行（如 off）；只对设备控制生效",
                    },
                },
                "required": ["name"],
            },
        ),
        LlmToolSchema(
            name="list_scheduled_tasks",
            description="列出已创建的计划任务及其下次执行时间、最近执行结果。",
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="cancel_scheduled_task",
            description="删除计划任务。",
            parameters={
                "type": "object",
                "properties": {
                    "task_id": {"type": "string", "description": "计划任务 ID"},
                    "name": {"type": "string", "description": "或按任务名称关键词删除"},
                },
            },
        ),
        LlmToolSchema(
            name="web_search",
            description=(
                "联网搜索（受用户开关与域名白名单约束）。查天气、新闻、常识或家政技巧时使用；"
                "返回标题、摘要，必要时附前几条结果的网页正文。不要把搜索结果当作设备状态。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "搜索关键词"},
                    "count": {
                        "type": "integer",
                        "description": "返回结果数，默认 5，最大 8",
                        "minimum": 1,
                        "maximum": 8,
                    },
                    "detail": {
                        "type": "integer",
                        "description": "需要正文摘取的结果条数，默认 2；0 表示只要摘要，最大 3",
                        "minimum": 0,
                        "maximum": 3,
                    },
                },
                "required": ["query"],
            },
        ),
    ]


# 其余工具族
def _search_and_control_schemas() -> list[LlmToolSchema]:
    """搜索 / 查状态 / 控制设备 / 列房间这几类基础工具的 schema。"""
    return [
        LlmToolSchema(
            name="search_entities",
            description=(
                "按名称或类型搜索智能家居设备，返回匹配的设备列表（含 entity_id、名称、当前状态）。"
                "搜索范围是 HomeOS 房间绑定与 HA 区域并集，以及常用监控列表。"
                "控制或查询设备前，先用它找到 entity_id。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "搜索关键词，如 客厅灯、空调、温度",
                    },
                },
                "required": ["query"],
            },
        ),
        LlmToolSchema(
            name="get_entity_state",
            description="查询单个设备的当前状态（开/关、温度值等）。",
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {
                        "type": "string",
                        "description": "设备唯一ID，如 light.living_room",
                    },
                },
                "required": ["entity_id"],
            },
        ),
        LlmToolSchema(
            name="control_device",
            description=(
                "控制智能家居设备，如开关灯、开关空调、调温度、toggle 虚拟开关。"
                "高危设备（门锁/安防/燃气）会被安全策略拒绝。input_boolean 类开关用 service=toggle。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "domain": {
                        "type": "string",
                        "description": "设备域，如 light, switch, climate",
                    },
                    "service": {
                        "type": "string",
                        "description": "动作，如 turn_on, turn_off, set_temperature",
                    },
                    "entity_id": {"type": "string", "description": "设备唯一ID"},
                    "service_data": {
                        "type": "object",
                        "description": (
                            '附加参数，如 {"temperature": 24}。'
                            '安防布防（alarm_control_panel.alarm_arm_*）可传 {"code": "1234"}；'
                            "code 只对安防 / 门锁域生效，其它域会被过滤。"
                        ),
                    },
                },
                "required": ["domain", "service", "entity_id"],
            },
        ),
        LlmToolSchema(
            name="list_areas",
            description="列出所有房间/区域。",
            parameters={"type": "object", "properties": {}},
        ),
    ]


def _room_and_mode_schemas() -> list[LlmToolSchema]:
    """房间快照 / 按房间批量控制 / 场景 / 家庭模式这几类工具 schema。"""
    return [
        LlmToolSchema(
            name="get_area_snapshot",
            description=('获取某个房间内所有设备的当前状态快照，用于理解"客厅现在几度、灯开没开"这类环境感知问题。'),
            parameters={
                "type": "object",
                "properties": {
                    "area_id": {"type": "string", "description": "房间ID"},
                },
                "required": ["area_id"],
            },
        ),
        LlmToolSchema(
            name="control_room",
            description=(
                '按房间批量控制设备。当用户说"打开书房所有灯""把客厅的灯都关了""开卧室空调"这类'
                "【针对整个房间/区域】的指令时，优先用它，一步到位。房间用名称即可（如 书房、客厅）。"
                "设备来自 HomeOS 房间绑定与 HA 区域并集。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "room": {
                        "type": "string",
                        "description": "房间名称或ID，如 书房、客厅",
                    },
                    "domain": {
                        "type": "string",
                        "description": (
                            "只控制该类设备，如 light(灯)、climate(空调)、fan(风扇)；不填则控制房间内全部可控设备"
                        ),
                    },
                    "service": {
                        "type": "string",
                        "description": "动作，如 turn_on, turn_off",
                    },
                    "service_data": {
                        "type": "object",
                        "description": '附加参数，如 {"temperature": 24}',
                    },
                },
                "required": ["room", "service"],
            },
        ),
        LlmToolSchema(
            name="activate_scene",
            description=(
                '触发 Home Assistant 的场景（scene.*）或脚本（script.*）。当用户说"执行回家场景"'
                '"运行××脚本""激活××模式"，且 list_scenes 返回的 ha_scenes 中存在对应项时使用。'
                '出于安全考虑，只有用户在"场景语音控制"允许清单中显式勾选过的场景 / 脚本才能执行；'
                "未授权时会被拦截，需如实告知用户去设置里勾选，不要改用控制设备绕开限制。"
                "可用 entity_id 精确指定，或只给名称由系统解析。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "scene": {
                        "type": "string",
                        "description": "场景 / 脚本名称（如 回家、观影模式）或 entity_id 前缀关键词",
                    },
                    "entity_id": {
                        "type": "string",
                        "description": "可选：精确的 scene.* / script.* 实体 ID，优先于名称匹配",
                    },
                },
                "required": ["scene"],
            },
        ),
        LlmToolSchema(
            name="activate_home_mode",
            description=(
                '切换家庭模式（如 在家/离家/睡眠/度假）。当用户说"切换到离家模式""开启睡眠模式"'
                '"设为度假模式"这类【整体模式切换】的指令时使用。'
            ),
            parameters={
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "家庭模式名称或ID",
                    },
                },
                "required": ["name"],
            },
        ),
    ]


def _status_and_scene_schemas() -> list[LlmToolSchema]:
    """全屋状态 / 天气 / 日历 / 场景列表 / 家庭模式列表这几类查询工具 schema。"""
    return [
        LlmToolSchema(
            name="get_home_status",
            description=(
                "获取全屋整体状态概览：当前家庭模式、实体总数、开灯数、开启中的设备、"
                "门窗/窗帘状态、安防状态、平均温湿度、今日用电，以及是否有人在家、"
                '在家几人、哪些房间有人。当用户问"家里现在什么状态"'
                '"整体情况怎么样""家里有没有异常""家里有人吗""哪个房间有人"时使用。无需参数。\n'
                "返回里的控制类计数（lights_on / switches_on / covers_open / locks_unlocked / "
                "media_playing / fans_on / climate_on）只统计**常用设备**里配置的实体，"
                "与首页快捷组角标同口径；未配置的类别按全屋统计。\n"
                "`unavailable` 是**离线设备台数**（按设备归组，不含 device_tracker 与设备自身的"
                "诊断读数），回答时要说「N 台设备离线」；`unavailable_entities` 是同一批设备涉及的"
                "实体条数，仅在用户追问细节时才提，不要拿它当台数。"
            ),
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="get_weather",
            description=(
                '查询室外当前天气（温度、天气状况）。当用户问"今天外面几度""外面冷吗""今天天气怎么样"时使用。无需参数。'
            ),
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="get_calendar",
            description=(
                '查询日历外出安排：当前是否处于外出时段、接下来何时外出。当用户问"今天要出门吗"'
                '"什么时候外出"时使用。只回答「是否外出」，具体日历事件（明天有什么安排、'
                "帮我在日历里加一条）请用 manage_calendar。无需参数。"
            ),
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="list_scenes",
            description=(
                "列出 Home Assistant 侧可用场景（ha_scenes，含 scene.* / script.*，"
                "其中 allowed 表示是否已授权语音执行）。当用户问有哪些场景、想执行场景但不确定名字时先调用。"
            ),
            parameters={"type": "object", "properties": {}},
        ),
        LlmToolSchema(
            name="list_home_modes",
            description="列出家庭模式名称（在家/离家/睡眠等）。切换模式前可先列出。",
            parameters={"type": "object", "properties": {}},
        ),
    ]


def _device_detail_schemas() -> list[LlmToolSchema]:
    """亮度 / 窗帘位置 / 媒体控制 / 摄像头查询这几类细粒度工具 schema。"""
    return [
        LlmToolSchema(
            name="set_light_brightness",
            description="设置灯的亮度（0-100）。需要 entity_id。",
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {"type": "string", "description": "灯实体 ID，如 light.living_room"},
                    "brightness": {"type": "number", "description": "亮度 0-100"},
                },
                "required": ["entity_id", "brightness"],
            },
        ),
        LlmToolSchema(
            name="set_cover_position",
            description="设置窗帘/遮阳开合位置（0 全关，100 全开）。",
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {"type": "string", "description": "cover 实体 ID"},
                    "position": {"type": "number", "description": "开合百分比 0-100"},
                },
                "required": ["entity_id", "position"],
            },
        ),
        LlmToolSchema(
            name="media_control",
            description=(
                "控制媒体播放器，或点歌 / 打开电视应用。"
                "on/off/volume 需要 entity_id（Apple TV 的 off 走待机）；"
                "play/pause/stop/next/previous 也可以只给房间（area_id 或 area_name），"
                "按该房间里正在播放 / 暂停的音乐设备自动定位；"
                "search_music/play_music/play_track 用 artist + track（走 Music Assistant，"
                "area_id / area_name 指定默认音箱房间）；"
                "open_tv_app 用 entity_id 或 area_id/area_name + app（走设备画像）。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {"type": "string", "description": "media_player 实体 ID（点歌可省略）"},
                    "action": {
                        "type": "string",
                        "description": "动作类型",
                        "enum": [
                            "on",
                            "off",
                            "play",
                            "pause",
                            "stop",
                            "next",
                            "previous",
                            "volume",
                            "search_music",
                            "play_music",
                            "play_track",
                            "open_tv_app",
                        ],
                    },
                    "volume": {"type": "number", "description": "音量 0-1，仅 action=volume 时需要"},
                    "artist": {"type": "string", "description": "歌手（点歌用）"},
                    "track": {"type": "string", "description": "歌曲名（点歌用）"},
                    "app": {"type": "string", "description": "电视应用名（open_tv_app 用）"},
                    "area_id": {
                        "type": "string",
                        "description": "房间 ID（点歌默认音箱 / open_tv_app 选电视 / 按房间控制播放用）",
                    },
                    "area_name": {
                        "type": "string",
                        "description": "房间名称（如 客厅、书房）；与 area_id 二选一，优先 area_id",
                    },
                },
                "required": ["action"],
            },
        ),
        LlmToolSchema(
            name="media_list_recent_arrivals",
            description=(
                "查询家里影视库最近入库的记录（MoviePilot 拉取完成后经通知服务入库的片单）。"
                '用户问"最近有什么新电影""家里新到了什么剧"时使用；'
                "问院线或公网资讯请用 web_search。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "media_type": {
                        "type": "string",
                        "description": "movie 只看电影 / tv 只看剧集；不填则全部",
                        "enum": ["movie", "tv"],
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，1-20，默认 10",
                        "minimum": 1,
                        "maximum": 20,
                    },
                },
            },
        ),
        LlmToolSchema(
            name="manage_wake_words",
            description=(
                "读取或修改智能音箱共享唤醒词。修改仅管理员可用；"
                "若某台音箱开启了「允许此音箱通过语音添加唤醒词」，也可以引导用户直接对音箱说"
                "「添加唤醒词 + 词名」。一次最多 10 个词，每个 1-20 字符（中文 / 英数 / 空格）。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "list 读取 / add 追加 / replace 整表替换 / remove 删除",
                        "enum": ["list", "add", "replace", "remove"],
                    },
                    "words": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "add / replace / remove 需要的词列表（1-10 个）",
                    },
                },
                "required": ["action"],
            },
        ),
        LlmToolSchema(
            name="query_camera",
            description=(
                "查询摄像头当前状态（是否录像/是否运动）并返回一张最新快照图片。"
                "回答「看看客厅摄像头」「门口有人吗」时使用；受限账号或未授权摄像头会被拒绝。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "entity_id": {"type": "string", "description": "camera 实体 ID"},
                },
                "required": ["entity_id"],
            },
        ),
    ]


def _insight_schemas() -> list[LlmToolSchema]:
    """能耗 / 历史 / 通知 / 天气预报这几类只读洞察工具 schema。"""
    return [
        LlmToolSchema(
            name="get_energy_usage",
            description=(
                "查询家庭用电：近 N 天总用电、今日用电、本月用电、每日曲线与用电最多的设备。"
                '当用户问"这个月用了多少电""今天耗电多少""哪个设备最费电"时使用。'
                "电表按 device_class=energy / 单位 kWh|Wh|MWh 自动发现（实体名不需要含 energy），"
                "接入时会用 HA 统计/历史回填近 7 天；家里确实没有电量实体时才返回 0。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "days": {
                        "type": "integer",
                        "description": "回溯天数，1-90，默认 7",
                        "minimum": 1,
                        "maximum": 90,
                    },
                },
            },
        ),
        LlmToolSchema(
            name="query_events",
            description=(
                "查询设备状态变更历史（谁在什么时候从什么状态变成什么状态）。"
                '当用户问"刚才谁开了灯""客厅灯什么时候开的""今天有哪些设备变过"时使用。'
                "最新在前；可按实体 ID 或设备类型过滤。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "hours": {
                        "type": "integer",
                        "description": "回溯小时数，1-168，默认 24",
                        "minimum": 1,
                        "maximum": 168,
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，1-50，默认 20",
                        "minimum": 1,
                        "maximum": 50,
                    },
                    "entity_id": {
                        "type": "string",
                        "description": "可选：只看某个设备，如 light.living_room",
                    },
                    "domain": {
                        "type": "string",
                        "description": "可选：只看某类设备，如 light、switch、binary_sensor",
                    },
                },
            },
        ),
        LlmToolSchema(
            name="get_notifications",
            description=(
                "查询通知中心：未读数量 + 最近通知（含级别、来源、关联设备、时间）；"
                "action=mark_all_read 可把全部未读标记为已读。"
                '当用户问"有什么通知""有没有未读消息""刚才报警了吗"时使用；'
                '说"都标记已读""清掉未读"时用 mark_all_read。'
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "list 查询（默认）/ mark_all_read 全部标记已读",
                        "enum": ["list", "mark_all_read"],
                    },
                    "limit": {
                        "type": "integer",
                        "description": "最多返回条数，1-50，默认 10",
                        "minimum": 1,
                        "maximum": 50,
                    },
                    "unread_only": {
                        "type": "boolean",
                        "description": "只返回未读通知，默认 false",
                    },
                },
            },
        ),
        LlmToolSchema(
            name="get_weather_forecast",
            description=(
                "查询未来天气预报（约 3 小时一个时段：温度、天气、降水概率）。"
                '当用户问"今天会下雨吗""明天天气怎么样""需要带伞吗"时使用。'
                "与 get_weather（当前天气）互补。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "count": {
                        "type": "integer",
                        "description": "返回时段数，1-24，默认 8（约 24 小时）",
                        "minimum": 1,
                        "maximum": 24,
                    },
                },
            },
        ),
    ]


#: ``send_notification`` 的工具描述：字段多、解释长，单独定义避免在字典里做隐式字符串拼接。
_SEND_NOTIFICATION_DESCRIPTION = (
    "仅在用户明确要求发送消息到手机 App、站内通知、企微或邮件时调用（例如发菜谱、长备忘、给某人手机发消息）。"
    '室内叫人/传话（如"叫爸爸回来吃饭""叫他们起床""跟主卧说一声"）请优先使用 announce_to_speakers，'
    '延时叫人请用 schedule_task(domain="__aura_intercom__", service="announce_to_speakers")。'
    "只能走系统已配置的通道，不能指定手机号或链接；只发一条，不要连续刷屏。"
    '用户说"发到手机""发到我手机上"时用 target_scope=self；'
    '明确点名（"发到妈妈手机上"）时把名字填进 target_recipient。'
    "target_scope=all（全屋群发）仅管理员可用；渠道边界：target_scope=self 仅推个人手机/App，不发企微或邮件。"
)


def _business_schemas() -> list[LlmToolSchema]:
    """业务能力族：通知推送 / 传话广播 / 待办清单 / 日历事件 / 偏好记忆。"""
    return [
        LlmToolSchema(
            name="announce_to_speakers",
            description=(
                "室内叫人/跨房间语音传话/远程全屋广播的首选工具（不会发送企微或邮件）。"
                "自动并发播报到已授权的语音音箱以及 Home Assistant 中开启广播的媒体音箱（如 HomePod）。"
                '支持室内调用（如"叫他们都出来吃饭啦""叫爸爸回来吃饭""跟主卧说一声快递到了"）'
                '与手机远程广播（如"在家里广播：快看手机，给爸爸回个电话"）。'
                '延时/定时喊话请用 schedule_task(domain="__aura_intercom__", service="announce_to_speakers")；'
                "明确要发手机/企微/邮件才用 send_notification。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "message": {
                        "type": "string",
                        "description": "要向目标音箱播报的简洁正文（上限 80 字，例如“快出来吃饭啦”“快看手机，给爸爸回个电话”）",
                    },
                    "target_scope": {
                        "type": "string",
                        "enum": ["others", "all", "room", "member"],
                        "description": (
                            "target_scope 优先级：只要句中指明了具体房间（如“在客厅发出测试广播”），"
                            "无论从手机/网页/渠道还是音箱发起，都必须使用 room 并填写 target_room；"
                            "指明具体成员使用 member 并填写 target_member；"
                            "仅在未指定具体房间或成员且明确要求向全屋广播时才用 all（适合远程全屋广播）；"
                            "others 仅用于除当前发起音箱/所在房间外的其他音箱。"
                        ),
                    },
                    "target_room": {
                        "type": "string",
                        "description": "当 target_scope=\"room\" 时填写房间名称（如“书房”“主卧”）。",
                    },
                    "target_member": {
                        "type": "string",
                        "description": "当 target_scope=\"member\" 时填写家庭成员称呼或别名（如“爸爸”“妈妈”）。",
                    },
                    "confirm_quiet_hours": {
                        "type": "boolean",
                        "description": "仅当上一轮已提示当前处于夜间免打扰时段且用户明确确认仍要广播时传 true，否则不要传。",
                    },
                },
                "required": ["message", "target_scope"],
            },
        ),
        LlmToolSchema(
            name="send_notification",
            description=_SEND_NOTIFICATION_DESCRIPTION,
            parameters={
                "type": "object",
                "properties": {
                    "message": {"type": "string", "description": "消息正文（1-1500 字，超长会自动截断）"},
                    "title": {"type": "string", "description": "标题（可选，最多 120 字）"},
                    "level": {
                        "type": "string",
                        "description": "普通 info（默认）/ 需要强调的 warn",
                        "enum": ["info", "warn"],
                    },
                    "channels": {
                        "type": "array",
                        "items": {"type": "string", "enum": ["in_app", "socket", "webpush", "wecom", "email"]},
                        "description": "投递渠道子集；不填走通知中心默认通道",
                    },
                    "target_scope": {
                        "type": "string",
                        "enum": ["self", "all"],
                        "description": "self=只推个人手机（默认）；all=全屋广播（仅管理员）",
                    },
                    "target_recipient": {
                        "type": "string",
                        "description": "点名的成员显示名或用户名（如「妈妈」）；不填时语音端用该音箱的默认接收人",
                    },
                },
                "required": ["message"],
            },
        ),
        LlmToolSchema(
            name="manage_todo",
            description=(
                "管理待办 / 购物清单：列出条目、添加、完成、删除、清理已完成。"
                '当用户说"把牛奶加到购物清单""购物清单还有什么""完成牛奶""删掉鸡蛋"时使用。'
                "有多个清单且未指定时先返回候选，需追问用户。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "list 列出 / add 添加 / complete 完成 / remove 删除 / clear_completed 清理已完成",
                        "enum": ["list", "add", "complete", "remove", "clear_completed"],
                    },
                    "entity_id": {"type": "string", "description": "清单实体 ID（todo.*）；只有一个清单时可省略"},
                    "item": {"type": "string", "description": "条目内容（add / complete / remove 必填）"},
                    "due": {
                        "type": "string",
                        "description": "add：截止时间，YYYY-MM-DD（全天）或 YYYY-MM-DD HH:MM（定时），可选",
                    },
                },
                "required": ["action"],
            },
        ),
        LlmToolSchema(
            name="manage_calendar",
            description=(
                "查询或创建 HA 日历事件。list 查某段时间的安排；create 新建事件。"
                '用户说"明天下午有什么安排""帮我加个周五下午三点的会"时使用；'
                "只问是否外出时段请用 get_calendar。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "list 查询 / create 创建",
                        "enum": ["list", "create"],
                    },
                    "entity_id": {"type": "string", "description": "日历实体 ID（calendar.*）；只有一个日历时可省略"},
                    "summary": {"type": "string", "description": "create：事件标题"},
                    "start": {"type": "string", "description": "开始时间（ISO 或 YYYY-MM-DD HH:MM）；list 时默认现在"},
                    "end": {
                        "type": "string",
                        "description": "结束时间；list 时默认 7 天后，create 时默认开始后 1 小时",
                    },
                    "all_day": {"type": "boolean", "description": "create：是否全天事件"},
                    "location": {"type": "string", "description": "create：地点（可选）"},
                    "description": {"type": "string", "description": "create：备注（可选）"},
                },
                "required": ["action"],
            },
        ),
        LlmToolSchema(
            name="manage_memory",
            description=(
                "记住或忘记用户的长期偏好（如「我睡觉喜欢灯调到 20%」「我不喜欢空调直吹」）。"
                "只在用户表达**长期**偏好时使用；一次性指令、设备当前状态、访客信息、"
                "密码/证件等敏感内容不要写入。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "remember 记住 / forget 忘记",
                        "enum": ["remember", "forget"],
                    },
                    "content": {"type": "string", "description": "偏好内容（<=200 字）"},
                },
                "required": ["action", "content"],
            },
        ),
        LlmToolSchema(
            name="manage_learning",
            description=(
                "管理设备别名、房间默认设备与习惯候选。"
                "用户明确说「以后叫它 X」「客厅默认开这台空调」时用 teach_alias / teach_area_default；"
                "撤销错误学习用 revert；查看已学内容用 list；处理习惯提示用 habit_*。"
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "操作类型",
                        "enum": [
                            "teach_alias",
                            "teach_area_default",
                            "list",
                            "revert",
                            "pause",
                            "resume",
                            "delete",
                            "habit_list",
                            "habit_dismiss",
                            "habit_accept",
                            "habit_reset",
                        ],
                    },
                    "alias": {"type": "string", "description": "别名（teach_alias 用，<=60 字）"},
                    "area_id": {"type": "string", "description": "房间 ID（teach_area_default 用）"},
                    "domain": {"type": "string", "description": "设备域，如 light / climate（teach_area_default 用）"},
                    "entity_id": {"type": "string", "description": "目标实体 ID"},
                    "config_id": {"type": "string", "description": "学习配置 ID（revert/pause/resume/delete 用）"},
                    "revision": {"type": "integer", "description": "期望 revision（revert 时防覆盖）"},
                    "candidate_id": {"type": "string", "description": "习惯候选 ID"},
                    "status": {"type": "string", "description": "习惯候选状态过滤（habit_list 用）"},
                    "scope": {"type": "string", "description": "作用域过滤（list 用）"},
                },
                "required": ["action"],
            },
        ),
    ]


@cache
def _home_tool_schemas() -> tuple[LlmToolSchema, ...]:
    """构建并缓存整张 schema 表（进程内只跑一次）。"""
    return (
        *_search_and_control_schemas(),
        *_room_and_mode_schemas(),
        *_status_and_scene_schemas(),
        *_device_detail_schemas(),
        *_insight_schemas(),
        *_business_schemas(),
        *_automation_schemas(),
        *_automation_draft_schemas(),
    )


def build_home_tool_schemas() -> list[LlmToolSchema]:
    """返回暴露给 LLM 的工具 schema 列表。

    包含搜索、查状态、控制设备、列房间、房间快照、按房间批量控制等工具。
    只读洞察工具（能耗 / 历史 / 通知 / 预报）单独一组，便于后续按配置裁剪。

    每轮对话都会取一次 schema 表，而表是近千行静态字面量，逐轮重建纯属浪费：
    这里按进程缓存一次，返回新的 list 但元素共享。schema 表视为只读；调用方要改字段
    请先 copy.deepcopy，否则会污染所有会话。
    """
    return list(_home_tool_schemas())
