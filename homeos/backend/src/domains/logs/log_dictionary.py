"""全局日志中文字典：阶段、上下文键、事件类型、级别与来源标签。

词表在查询接口、导出文件与前端查看器之间共用：后端写入事件时用 :func:`event_identity`
归一化 ``source`` / ``category`` / ``eventType``，查询与导出再用同一份标签渲染。
"""

from __future__ import annotations

from typing import Any

CONTEXT_LABELS: dict[str, str] = {
    "requestId": "请求编号",
    "path": "请求路径",
    "method": "请求方法",
    "status": "响应状态",
    "durationMs": "耗时（毫秒）",
    "page": "页面",
    "projectId": "仪表盘编号",
    "componentId": "控件编号",
    "entityId": "实体",
    "service": "服务",
    "displayId": "展示设备编号",
    "displayName": "展示设备名称",
    "actor": "操作账号",
    "userAgent": "浏览器信息",
    "code": "诊断代码",
    "line": "行号",
    "column": "列号",
    "phase": "发生阶段",
    "reason": "失败原因",
    "hint": "建议检查",
    "hours": "历史范围（小时）",
    "componentIds": "关联控件编号（最多6项）",
    "appVersion": "程序版本",
    "frontendRevision": "服务端前端修订",
    "clientFrontendRevision": "浏览器前端修订",
    "pageSessionId": "本次页面编号",
    "firstRequestId": "首次请求编号",
    "lastRequestId": "最近请求编号",
    "requestIds": "近期请求编号",
    "durationMinMs": "最短耗时（毫秒）",
    "durationMaxMs": "最长耗时（毫秒）",
    "droppedEvents": "浏览器丢失条数",
    "operation": "相关操作",
    "projectName": "仪表盘名称",
    "componentName": "控件名称",
    "entityName": "实体名称",
    "modelType": "模型类型",
    "eventType": "事件类型",
    "correlationId": "关联事件编号",
    "revision": "当前修订",
    "previousRevision": "原修订",
    "persistenceState": "保存进度",
    "retryAfterSeconds": "计划重试间隔（秒）",
    "peer": "请求来源地址（服务端观察）",
    "bindingId": "三维绑定编号",
    "bindingModelId": "三维模型编号",
    "bindingFloorId": "楼层编号",
    "parameterFields": "服务参数字段（不含值）",
    "connectionName": "HA 连接名称",
    "pairingId": "配对入口编号",
    "connectionRevision": "HA配置版本指纹（不含凭据）",
    "reasonCode": "具体原因代码",
    "attemptCount": "累计尝试次数",
    "stage": "环节",
    "configurationPath": "配置字段路径",
    "validationOmitted": "未展开校验项数",
    "validationRule": "首项校验要求",
    "upstreamStatus": "上游 HTTP 状态",
    "exceptionType": "底层异常",
    "errno": "系统错误号",
    "causeReason": "底层原因",
    "causeLocation": "源码位置",
    "requestEvidence": "请求关联说明",
    "requestTimestamp": "所选请求时间",
}

BACKUP_PHASES: dict[str, str] = {
    "backup-export": "生成业务备份",
    "backup-inspect": "检查业务备份",
    "backup-restore": "恢复业务备份",
    "backup-workspace": "创建备份工作目录",
    "backup-drain-http": "等待业务请求排空",
    "backup-drain-ws": "等待实时连接排空",
    "backup-stop-ha": "停止 HA 连接",
    "backup-drain-studio": "等待户型导图保存",
    "backup-admin-check": "复核备份管理员身份",
    "backup-flush-studio": "补写待交付的户型文件",
    "backup-prune": "核对户型快照",
    "backup-snapshot": "读取数据库快照",
    "backup-decrypt": "解密 HA 连接凭据",
    "backup-pack": "打包业务素材",
    "backup-validate": "校验户型、模型与材质",
    "backup-manifest": "写入备份清单",
    "backup-encrypt": "加密备份文件",
    "backup-finalize": "完成备份文件生成",
    "backup-upload": "接收备份文件",
    "backup-open": "解密备份包",
    "backup-restore-check": "校验待恢复内容",
    "backup-rollback-copy": "保留恢复前的业务副本",
    "backup-restore-write": "写入恢复数据库",
    "backup-restore-files": "恢复业务文件",
    "backup-restore-commit": "提交恢复事务",
    "backup-reindex": "更新恢复后的索引与缓存",
    "backup-resume": "恢复 HA 连接与业务访问",
}

PHASE_LABELS: dict[str, str] = {
    **BACKUP_PHASES,
    "studio-draft-read": "读取户型草稿",
    "image-read": "读取图片文件",
    "font-read": "读取字体文件",
    "theme-read": "读取材质主题",
    "theme-list": "读取材质主题库",
    "render-cache-check": "校验 3D 缓存图层",
    "interaction3d-validation": "校验 3D 控件配置",
    "request-validation": "校验请求字段",
    "ha-weather": "读取天气预报",
    "ha-percentage": "读取百分比来源",
    "ha-numeric": "读取数值来源",
    "ha-vacuum": "读取扫地机位置",
    "ha-media-browse": "浏览 HA 媒体",
    "ha-camera-stream": "申请摄像头流地址",
    "ha-media-request": "向 HA 请求媒体",
    "startup": "程序启动",
    "ready": "程序就绪",
    "shutdown": "程序停止",
    "accepted": "建立连接",
    "rejected": "拒绝或终止连接",
    "disconnected": "连接断开",
    "subscribe": "订阅实体",
    "camera-stream": "摄像头持续传输",
    "history": "读取实体历史",
    "device-control": "设备服务调用",
    "component-action": "控件操作",
    "editor-operation": "编辑器操作",
    "runtime-operation": "显示端操作",
    "save-draft": "仪表盘保存",
    "display-refresh": "仪表盘刷新",
    "cover-memory": "窗帘位置记忆",
    "project-create": "创建仪表盘",
    "project-copy": "复制仪表盘",
    "project-delete": "删除仪表盘",
    "project-save": "保存仪表盘",
    "project-read": "读取仪表盘",
    "studio-save": "户型草稿保存",
    "studio-exit-save": "退出前保存户型",
    "studio-save-delivery": "户型文件交付",
    "studio-export": "户型导出",
    "login": "管理员登录",
    "logout": "结束登录",
    "account-setup": "管理员账号设置",
    "display-pairing": "显示设备配对管理",
    "ha-connect": "HA连接",
    "ha-catalog": "HA实体目录",
    "license-state": "授权状态变化",
    "license-operation": "授权操作",
    "interaction3d-control": "三维设备操作",
    "hls-playback": "视频播放",
    "hls-setup": "视频初始化",
    "go2rtc-relay": "视频中转",
    "dashboard-fonts": "仪表盘字体",
    "studio-fonts": "户型字体",
    "image-upload": "图片上传",
    "auto-diagram-lighting-save": "保存导图光照",
    "studio-model-load": "3D模型加载",
    "studio-webgl-init": "3D图形初始化",
    "studio-webgl-context": "3D图形上下文",
    "studio-shadow-atlas": "聚光灯阴影图集生成",
    "studio-batch-fallback": "几何合批回退",
    "model-hover-preview": "模型悬停预览",
    "interaction3d-cache-write": "3D缓存写入",
    "interaction3d-settled-cache": "3D稳定画面缓存",
    "request-diagnostics": "请求阶段诊断",
    "runtime-processing": "实时状态处理",
    "camera-audio": "启用摄像头声音",
    "drawing-material-theme": "绘制材质方案",
    "drawing-material-theme-list": "列出绘制材质",
    "drawing-theme-preview-restore": "恢复绘制预览",
    "floor-model-preparation": "准备楼层模型",
    "full_snapshot": "全量状态快照",
    "ha-reconcile": "核对实体状态",
    "history-timeout": "历史曲线超时",
    "interaction3d-lifecycle": "三维舞台生命周期",
    "interaction3d-runtime-load": "载入三维运行模块",
    "interaction3d-status-layer": "三维状态图层",
    "material-theme-load": "加载材质主题",
    "material-theme-texture": "加载材质纹理",
    "runtime-hydration": "补齐实时状态",
    "stage-load": "载入三维舞台",
    "stage-module": "加载舞台模块",
    "stage-presentation": "显示舞台画面",
    "stage-resource-retry": "重新读取舞台资源",
    "studio-editing-startup": "启动户型编辑",
    "studio-editor-precompile": "编辑区预编译",
    "studio-initial-precompile": "首屏材质预编译",
    "studio-light-cache": "生成光照缓存",
    "studio-light-cache-restore": "恢复光照缓存",
    "studio-light-precompile": "灯光材质预编译",
    "studio-model-precompile": "模型材质预编译",
    "studio-retained-precompile": "保留场景预编译",
    "studio-startup": "启动户型绘制",
    "websocket-disconnected": "实时连接断开",
    "websocket-message": "处理实时消息",
    "websocket-reconnected": "实时连接恢复",
    "websocket-timeout": "实时消息超时",
    "unhandled-rejection": "未处理的异步错误",
    "go2rtc-playback": "摄像头中转播放",
    "display-lost": "展示连接丢失",
    "display-probe-blocked": "展示连接校验受阻",
    "display-recovered": "展示连接恢复",
    "interaction3d-access": "校验三维授权",
    "authorization-shell": "三维授权检查",
    "backup-maintenance": "备份或恢复维护",
    "ha-test": "测试 HA 连接",
    "ha-discovery": "发现 HA 地址",
    "ha-translations": "同步实体翻译",
    "ha-manual-sync": "手动同步实体",
    "resource-write": "写入资源",
    "startup-recovery": "启动恢复",
    "video": "视频资源",
    "audio": "音频资源",
    "img": "图片资源",
    "script": "脚本资源",
    "link": "样式资源",
}

LEVEL_LABELS: dict[str, str] = {
    "info": "信息",
    "success": "成功",
    "warning": "警告",
    "error": "错误",
}

EVENT_TYPES: dict[str, str] = {
    "fault": "运行故障",
    "operation": "操作记录",
    "security": "认证与安全",
    "telemetry": "诊断追踪",
}

# 规范来源 -> 历史别名（旧版本写入日志时使用过这些叫法）。
_SOURCES: dict[str, tuple[str, ...]] = {
    "系统后台": (),
    "Home Assistant": ("HA Bridge",),
    "仪表盘编辑器": ("编辑器", "图片管理"),
    "展示设备": (),
    "3D 户型编辑器": ("3D户型图编辑器", "3D 户型图编辑器", "3D户型编辑器"),
    "3D 展示舞台": (),
    "授权服务": ("授权",),
    "摄像头中转": (),
    "未登录页面": ("登录与配对页面",),
}

_CATEGORIES: dict[str, tuple[str, ...]] = {
    "窗帘位置记忆": (),
    "系统": ("日志采集", "前端完整性"),
    "网络请求": (),
    "接口": (),
    "连接": ("实时连接",),
    "设备操作": ("设备控制",),
    "实体同步": (),
    "配置": (),
    "界面": ("3D 户型", "3D 图形"),
    "资源": ("资源加载", "文件", "图片", "图片管理", "仪表盘字体", "模型预览", "导出", "删除", "素材"),
    "摄像头": ("视频",),
    "性能": ("3D 准备", "3D 阴影", "3D 运行生命周期"),
    "备份": (),
    "账号": ("配对", "中控设备"),
    "授权": (),
}


def _aliases(groups: dict[str, tuple[str, ...]]) -> dict[str, str]:
    """把「规范名 -> 历史别名」展开成「任意叫法 -> 规范名」的查找表。"""
    return {item: key for key, values in groups.items() for item in (key, *values)}


SOURCE_NAMES: dict[str, str] = _aliases(_SOURCES)
CATEGORY_NAMES: dict[str, str] = _aliases(_CATEGORIES)

TYPE_NAMES: dict[str, str] = {
    **{key: key for key in EVENT_TYPES},
    **{value: key for key, value in EVENT_TYPES.items()},
    **dict.fromkeys(("诊断提示", "故障恢复", "状态变化", "降级提示"), "telemetry"),
}

DICTIONARY: dict[str, Any] = {
    "phases": PHASE_LABELS,
    "context": CONTEXT_LABELS,
    "types": EVENT_TYPES,
    "levels": LEVEL_LABELS,
    "sources": list(_SOURCES),
    "categories": list(_CATEGORIES),
}

_FAULT_WORDS = ("失败", "异常", "断开", "超时", "不可用", "中断")
_SECURITY_PHASES = frozenset({"login", "display-pairing", "interaction3d-access"})
_OPERATION_CATEGORIES = frozenset({"备份", "资源", "配置", "设备操作"})
_HTTP_FAULT_STATUSES = (500, 502, 503, 504)


def event_identity(event: dict[str, Any]) -> tuple[str, str, str]:
    """归一并返回 ``(source, category, eventType)``。

    新写入的事件在入库前就按来源 / 分类 / 事件类型归类，查询时才能按统一的
    类型（fault / operation / security / telemetry）和来源中文名筛选。
    """
    raw_context = event.get("context")
    context = raw_context if isinstance(raw_context, dict) else {}
    phase = context.get("phase")
    raw_category = str(event.get("category") or "").strip()
    raw_source = str(event.get("source") or "").strip()
    category = CATEGORY_NAMES.get(raw_category, raw_category or "系统")
    source = SOURCE_NAMES.get(raw_source, raw_source or "系统后台")
    if phase in {"go2rtc-relay", "go2rtc-playback"}:
        source = "摄像头中转"
    elif category == "授权" and source == "系统后台":
        source = "授权服务"
    elif (
        "/modules/interaction3d/stage.html" in str(context.get("page") or "")
        and source in {"展示设备", "3D 户型编辑器", "仪表盘编辑器"}
    ):
        source = "3D 展示舞台"

    kind = TYPE_NAMES.get(str(event.get("eventType") or "")) or TYPE_NAMES.get(str(context.get("eventType") or ""))
    code = str(context.get("code") or "")
    if category == "接口" and str(context.get("path") or "").startswith("/api/v1/backups/"):
        category = "备份"
        if type(context.get("status")) is int and context["status"] >= 400:
            kind = "fault"
    if phase == "cover-memory" and code.startswith("COVER_HISTORY_"):
        category = "窗帘位置记忆"
        if code.endswith("_RECOVERED"):
            kind = "telemetry"
        elif code.endswith("_FAILED"):
            kind = "fault"
    if event.get("message") == "Home Assistant 连接配置已删除":
        kind = "operation"
    if not kind:
        if phase in _SECURITY_PHASES or category == "账号":
            kind = "security"
        elif event.get("level") == "error" or (
            event.get("level") == "warning"
            and any(word in str(event.get("message") or "") for word in _FAULT_WORDS)
        ):
            kind = "fault"
        elif category in _OPERATION_CATEGORIES or str(event.get("message") or "").endswith("连接配置已删除"):
            kind = "operation"
        elif event.get("level") == "warning" and (
            context.get("status", 0) in _HTTP_FAULT_STATUSES or bool(context.get("reasonCode"))
        ):
            kind = "fault"
        else:
            kind = "telemetry"
    return source, category, kind


def is_abnormal(event: dict[str, Any]) -> bool:
    """单独的结果筛选：操作或安全事件同样可能失败。"""
    context = event.get("context") or {}
    level = event.get("level")
    if level == "success" or context.get("eventType") == "故障恢复":
        return False
    status = context.get("status")
    if level == "error" or event.get("eventType") == "fault" or context.get("eventType") == "降级提示":
        return True
    if type(status) is int and 400 <= status < 600:
        return True
    code = str(context.get("code") or "")
    return level == "warning" and (
        code == "BACKUP_BUSY" or any(code.endswith(suffix) for suffix in ("_DENIED", "_FAILED", "_LOCKED"))
    )

def log_dictionary() -> dict[str, Any]:
    """返回供查询接口、导出与查看器共用的完整日志字典。"""
    return DICTIONARY
