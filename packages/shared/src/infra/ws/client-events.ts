/** 收敛所有下发到前端（App / Web / 客户端）的 WS 事件名常量（WS_CLIENT_EVENTS）； */

export const WS_CLIENT_EVENTS = {
  // 语义分组（仅注释，不改顺序）：HA 连接健康 / 实体同步 / 通知语音 / 模式自动化 / 安防 / 人员在场 / 能耗·AI·地震
  HA_STATUS: 'ha_status',
  HA_QUEUE_DROPPED: 'ha_queue_dropped', // [HA连接] 队列丢弃告警
  APP_CONFIG_UPDATED: 'app_config_updated', // [配置] 应用配置热更新（常亮终端自动重载）
  INITIAL_STATES: 'initial_states', // [实体同步] 初始全量状态
  INITIAL_STATES_BEGIN: 'initial_states_begin', // [实体同步] 全量分片开始
  INITIAL_STATES_CHUNK: 'initial_states_chunk', // [实体同步] 全量分片数据块
  INITIAL_STATES_END: 'initial_states_end', // [实体同步] 全量分片结束
  STATE_CHANGED_BATCH: 'state_changed_batch', // [实体同步] 增量状态批量推送
  STATE_REPLAY: 'state_replay', // [实体同步] 状态重放
  ENTITY_CATALOG_CHANGED: 'entity_catalog_changed', // [实体同步] 实体目录变更（新增/删除/注册表刷新）
  SYNC_ERROR: 'sync_error', // [HA连接] 同步错误
  RESYNC_SUGGESTED: 'resync_suggested', // [HA连接] 建议重新同步
  ENTITIES_STALE: 'entities_stale', // [实体同步] 实体状态过期
  NOTIFICATION: 'notification', // [通知语音] 站内通知
  HOME_MODE: 'home_mode', // [模式自动化] 家庭模式变更
  AUTOMATION_EXECUTED: 'automation_executed', // [模式自动化] 自动化执行结果
  SECURITY_MODE: 'security_mode', // [安防] 布防模式变更
  SECURITY_ZONES: 'security_zones', // [安防] 安防区域状态
  SECURITY_ALARM: 'security_alarm', // [安防] 安防告警
  SECURITY_ENTRY_PENDING: 'security_entry_pending', // [安防] 进入延时开始/窗口内合并
  SECURITY_ENTRY_RESOLVED: 'security_entry_resolved', // [安防] 进入延时结束（撤防取消/到点派发）
  SECURITY_EMERGENCY: 'security_emergency', // [安防] 紧急求助触发
  SECURITY_EMERGENCY_COMPLETED: 'security_emergency_completed', // [安防] 紧急求助结束
  PRESENCE_CHANGED: 'presence_changed', // [人员在场] 人员状态变更
  PRESENCE_ALL_LEFT: 'presence_all_left', // [人员在场] 全员离家
  ENERGY_ANOMALY: 'energy_anomaly', // [能耗] 能耗异常
  FRIGATE_DETECTION: 'frigate_detection', // [AI检测] Frigate 检测事件
  TTS_SPEAK: 'tts_speak', // [通知语音] TTS 播报
  ROOM_PRESENCE: 'room_presence', // [人员在场] 房间级在场
  EARTHQUAKE_ALERT: 'earthquake_alert', // [地震] 地震早期预警推送（全屏）
  EARTHQUAKE_CONFIRMATION: 'earthquake_confirmation', // [地震] 台网核定速报 / 迟到确认（公报弹层）
  EARTHQUAKE_CANCEL: 'earthquake_cancel', // [地震] 取消报 / 用户关闭预警
} as const
