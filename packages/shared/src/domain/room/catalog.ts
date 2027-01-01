export interface RoomCatalogEntry {
  /** 房间 ID（如 "living" / "master_bedroom"） */
  id: string
  /** 默认中文标签（如 "客厅"） */
  defaultLabel: string
  /** 是否为固定房间（不可删除） */
  fixed: boolean
  /** emoji 图标 */
  emoji: string
  /** 语音控制关键词（含中英文） */
  voiceKeywords: string[]
  /** entity_id 推断关键词 */
  inferKeywords: string[]
  /** HA area_registry 名称匹配模式 */
  areaPatterns: string[]
  /** 设备分组 key（用于按房间聚合设备列表） */
  deviceGroupKey: string
}

/** 全屋默认房间目录 — 环境映射 / 语音 / Widget 推断的统一来源 */
export const DEFAULT_ROOM_CATALOG: readonly RoomCatalogEntry[] = [
  {
    id: 'living',
    defaultLabel: '客厅',
    fixed: true,
    emoji: '🛋️',
    voiceKeywords: ['客厅', 'living', 'living_room', 'lounge', '起居室', '大厅'],
    inferKeywords: ['living', '客厅', 'living_room', 'lounge', '起居室', '大厅'],
    areaPatterns: ['living room', 'living', '客厅'],
    deviceGroupKey: 'living',
  },
  {
    id: 'dining',
    defaultLabel: '餐厅',
    fixed: true,
    emoji: '🍽️',
    voiceKeywords: ['餐厅', 'dining', 'dining_room', '饭厅'],
    inferKeywords: ['dining', '餐厅', 'dining_room', '饭厅'],
    areaPatterns: ['dining room', 'dining', '餐厅'],
    deviceGroupKey: 'dining',
  },
  {
    id: 'master_bedroom',
    defaultLabel: '主卧',
    fixed: true,
    emoji: '🛏️',
    voiceKeywords: ['主卧', 'master_bed', 'master_bedroom', '主卧室', '主人房'],
    inferKeywords: ['master_bed', 'master_bedroom', '主卧', '主卧室', '主人房'],
    areaPatterns: ['master bedroom', '主卧', '主卧室', 'bedroom'],
    deviceGroupKey: 'masterBed',
  },
  {
    id: 'elder_bedroom',
    defaultLabel: '老人房',
    fixed: true,
    emoji: '🛏️',
    voiceKeywords: ['老人', '老人房', 'elder', 'elderly', '父母', '父母房', '长辈房'],
    inferKeywords: [
      'elder',
      'elderly',
      '老人',
      '老人房',
      '父母',
      '父母房',
      '长辈房',
      'lao_ren',
      'lao_ren_fang',
      'laoren',
    ],
    areaPatterns: ['elder room', '老人房', 'lao ren fang', 'lao_ren_fang'],
    deviceGroupKey: 'elder',
  },
  {
    id: 'kids_bedroom',
    defaultLabel: '儿童房',
    fixed: true,
    emoji: '🛏️',
    voiceKeywords: ['儿童', '儿童房', 'kids', 'child', 'nursery', '婴儿房', '小孩房'],
    inferKeywords: ['kids', 'child', '儿童', '儿童房', 'nursery', '婴儿房', '小孩房'],
    areaPatterns: ['kids room', 'children', '儿童房'],
    deviceGroupKey: 'child',
  },
  {
    id: 'master_bath',
    defaultLabel: '主卫',
    fixed: true,
    emoji: '🛁',
    voiceKeywords: ['主卫', 'master_bath', 'master_bathroom', '主卫生间', '主卧卫生间'],
    inferKeywords: ['master_bath', 'master_bathroom', '主卫', '主卫生间', '主卧卫生间'],
    areaPatterns: ['master bathroom', '主卫', '主卫生间'],
    deviceGroupKey: 'masterBath',
  },
  {
    id: 'guest_bath',
    defaultLabel: '客卫',
    fixed: true,
    emoji: '🛁',
    voiceKeywords: ['客卫', '公卫', '次卫', 'guest_bath', 'guest_bathroom', '客用卫生间'],
    inferKeywords: ['guest_bath', 'guest_bathroom', '客卫', '公卫', '次卫', '客用卫生间'],
    areaPatterns: ['guest bathroom', 'guest bath', '客卫'],
    deviceGroupKey: 'guestBath',
  },
] as const

/** 房间环境传感器映射条目：房间 → 各维度实体 ID 的绑定。 */
export type EnvSensorMapEntry = {
  /** 房间自定义标签（覆盖 catalog.defaultLabel） */
  label?: string
  /** 绑定的 HA area_registry area_id（键即 area_id 时可省略，用于从 HA 注册表反推房间归属） */
  haAreaId?: string
  /** 温度传感器 entity_id（如 sensor.living_temperature） */
  temperature?: string
  /** 湿度传感器 entity_id */
  humidity?: string
  /** PM2.5 传感器 entity_id（µg/m³） */
  pm25?: string
  /** CO₂ 传感器 entity_id（ppm） */
  co2?: string
  /** 总挥发性有机物（TVOC）传感器 entity_id（参与 IAQ 综合评分） */
  tvoc?: string
  /** 人体/移动传感器 entity_id（快捷规则：人来灯亮） */
  motion?: string
  /** 灯光实体 entity_id（快捷规则：人来灯亮） */
  light?: string
  /** 空调/恒温器 entity_id（快捷规则：高温自动开空调） */
  climate?: string
  /** 仅绑定不展示在房间列表（工具间/走廊等后台环境监测点） */
  _hidden?: boolean
}

/**
 * 房间环境传感器映射字典：键为房间 slug（或 HA area_id），值为对应的 EnvSensorMapEntry。
 * 缺失键 / 键值为 undefined 均表示该房间未配置任何环境传感器绑定。
 */
export type EnvSensorMap = Record<string, EnvSensorMapEntry | undefined>

/**
 * 返回默认目录中房间的中文标签字符串数组（如 ['客厅', '餐厅', '主卧' ...]），用于语音房间枚举下拉。
 *
 * @returns 按目录顺序排列的中文标签数组
 */
export function getDefaultVoiceRoomLabels(): string[] {
  return DEFAULT_ROOM_CATALOG.map((room) => room.defaultLabel)
}

/**
 * 获取房间 Tab 对应的 emoji 图标；未命中目录时返回默认📍（定位 pin）。
 *
 * @param roomId  房间主键
 * @param catalog 房间目录
 * @returns emoji 单字符字符串；未知房间返回 '📍'
 */
export function roomTabEmoji(roomId: string, catalog: readonly RoomCatalogEntry[] = DEFAULT_ROOM_CATALOG): string {
  return catalog.find((room) => room.id === roomId)?.emoji || '📍'
}

/**
 * 构建「房间 ID → 实体推断关键词数组」的映射（用于从 HA entity_id 名反推房间归属）。
 *
 * @param catalog 房间目录
 * @returns { roomId: string[] } 映射；每个房间的 inferKeywords 已复制为新数组
 */
export function buildRoomInferKeywordsMap(
  catalog: readonly RoomCatalogEntry[] = DEFAULT_ROOM_CATALOG,
): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  for (const room of catalog) {
    map[room.id] = [...room.inferKeywords]
  }
  return map
}

/**
 * 判断某房间在环境传感器映射中是否被标记为隐藏（仅绑定不展示，如工具间/走廊）。
 *
 * @param sensorMap 环境传感器映射
 * @param roomId    房间主键
 * @returns true 表示该房间条目存在且 _hidden===true；其他情况（含缺条目）均返回 false
 */
export function isRoomHiddenInMap(sensorMap: EnvSensorMap, roomId: string): boolean {
  return sensorMap?.[roomId]?._hidden === true
}
