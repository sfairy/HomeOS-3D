/**
 * 模型 / 庭院 → 材质主题槽位的映射（上游 `model-material-theme-roles.js`）。
 *
 * 上游按「GLB 材质名 + 顶点角色属性」直接选槽；本仓库已经有更细的**语义角色**体系
 * （`resolveModelMaterialRole`：语义槽位表 → 材质名 → 角色表 → 顺序 → 默认），
 * 所以这里做两层收敛：
 *
 * 1. **角色 → 槽位** 的通用表（`ROLE_TO_SLOT`）：只放跨族一致的角色；
 * 2. **角色族 → 槽位** 的覆写表（`FAMILY_ROLE_SLOTS`）：同一角色名在不同族里是不同构件
 *    （`interior` 在柜子里是内腔、在马桶里是内胆；`base` 在柜子里是底座、在庭院里是铺装），
 *    必须先按 `resolveModelFamily` 收敛再落槽。
 *
 * 为什么必须按族收敛（2026-12 复核）：早期只留了一张通用角色表，于是
 * - 柜内腔 / 盆内腔（`interior`）全被刷成墙色；
 * - 庭院铺装 / 围栏 / 廊架 / 长椅（`base`）全被刷成深色木作，
 *   `courtyardStone/Wood/Grass` 三个室外槽实际不可达；
 * - 马桶 / 蹲便座圈（`seat`）被刷成沙发布；
 * - 木柜收边（`trim`）被刷成金属框。
 *
 * 收敛原则：
 * - 只映射**用户一眼能认出来**的部件（墙、地面、柜体、台面、软装、金属、家电）；
 * - 玻璃、发光体、屏、水、植被等保持原样 —— 上色会把「透明」变成「实心」；
 * - 映射不到就返回 `null`，调用方原样保留材质（即「主题只覆盖它认识的部件」）。
 */

import { resolveModelFamily, resolveModelMaterialRole } from './model-material-roles'
import type { MaterialThemeSlotId } from './material-theme-slots'

/**
 * 解析时能读到的材质状态。只用于「该不该让主题接管」的早退判定，
 * 不参与选槽（选槽只看角色 + 族）。
 */
export interface MaterialThemeSlotCandidate {
  transmission?: number
  emissiveMap?: unknown
  transparent?: boolean
  opacity?: number
}

/** 角色 → 槽位（跨族一致的那部分）。族内有差异的角色见 `FAMILY_ROLE_SLOTS`。 */
const ROLE_TO_SLOT: Readonly<Record<string, MaterialThemeSlotId>> = Object.freeze({
  body: 'furnitureWood',
  panel: 'cabinetWood',
  door: 'cabinetWood',
  drawer: 'cabinetWood',
  cabinetDoor: 'cabinetWood',
  wood: 'furnitureWood',
  woodwork: 'cabinetWood',
  joinery: 'cabinetWood',
  furniture: 'furnitureWood',
  furnitureLight: 'furnitureWood',
  furnitureDark: 'woodDark',
  furnitureSoft: 'softAccent',
  top: 'countertop',
  countertop: 'countertop',
  stone: 'countertop',
  marble: 'countertop',
  upholstery: 'sofaFabric',
  fabric: 'sofaFabric',
  bedding: 'bedding',
  rug: 'rug',
  curtain: 'curtain',
  base: 'woodDark',
  leg: 'woodDark',
  frame: 'metalFrame',
  metal: 'metalFrame',
  handle: 'metalFrame',
  trim: 'metalFrame',
  appliance: 'appliance',
  applianceDark: 'appliance',
  applianceSoft: 'appliance',
  device: 'appliance',
  interior: 'cabinetWood',
  accent: 'softAccent',
  // 以下角色在旧表里是「跨族合并」的典型错配来源，现已降级为族内覆写：
  // `seat`（洁具座圈 vs 沙发座面）、`paint`（柜体漆面 vs 墙面）。
  seat: 'sofaFabric',
})

/**
 * 角色族 → 角色 → 槽位。`null` = **该族下明确跳过**（与「没登记」不同）。
 *
 * 族名来自 `resolveModelFamily`（joinery / woodwork / upholstery / rug / ceramic /
 * appliance / device / curtain / plant / decor / pillar / stair / vehicle / lamp /
 * aquatic / tea / garden / tableware / media / fitness / kids / pet / furniture /
 * structure / misc）。
 */
const FAMILY_ROLE_SLOTS: Readonly<Record<string, Readonly<Record<string, MaterialThemeSlotId | null>>>> = Object.freeze(
  {
    /** 柜体 / 木作柜类：内腔与收边都是木作，不能借墙色 / 金属框。 */
    joinery: {
      body: 'cabinetWood',
      carcass: 'cabinetWood',
      frame: 'cabinetWood',
      side: 'cabinetWood',
      shelf: 'cabinetWood',
      door: 'cabinetWood',
      drawer: 'cabinetWood',
      panel: 'cabinetWood',
      cabinetDoor: 'cabinetWood',
      cabinetBody: 'cabinetWood',
      trim: 'cabinetWood',
      interior: 'cabinetWood',
      back: 'woodDark',
      base: 'woodDark',
      leg: 'woodDark',
      top: 'countertop',
      countertop: 'countertop',
      surface: 'countertop',
      slab: 'countertop',
      handle: 'metalFrame',
      metal: 'metalFrame',
      faucet: 'metalFrame',
      sink: 'metalFrame',
      accent: 'softAccent',
      stash: 'softAccent',
    },
    /** 木器家具：与柜体同口径，但主木色走 `furnitureWood`。 */
    woodwork: {
      body: 'furnitureWood',
      frame: 'furnitureWood',
      side: 'furnitureWood',
      shelf: 'cabinetWood',
      door: 'cabinetWood',
      drawer: 'cabinetWood',
      panel: 'cabinetWood',
      cabinetDoor: 'cabinetWood',
      cabinetBody: 'cabinetWood',
      trim: 'furnitureWood',
      interior: 'cabinetWood',
      back: 'woodDark',
      base: 'woodDark',
      leg: 'woodDark',
      top: 'countertop',
      countertop: 'countertop',
      surface: 'countertop',
      slab: 'countertop',
      wood: 'furnitureWood',
      handle: 'metalFrame',
      metal: 'metalFrame',
      accent: 'softAccent',
    },
    /** 软装：木腿不该变布料，床品不该变沙发面料。 */
    upholstery: {
      fabric: 'sofaFabric',
      cushion: 'sofaFabric',
      upholstery: 'sofaFabric',
      seat: 'sofaFabric',
      surface: 'sofaFabric',
      frame: 'woodDark',
      leg: 'woodDark',
      base: 'woodDark',
      dark: 'woodDark',
      shadow: 'woodDark',
      trim: 'woodDark',
      runner: 'bedding',
      linen: 'bedding',
      mattress: 'bedding',
      pillow: 'bedding',
      accent: 'softAccent',
      metal: 'metalFrame',
      handle: 'metalFrame',
    },
    /** 地毯：毯面 / 包边都归 `rug`。 */
    rug: {
      rugPile: 'rug',
      rugBorder: 'rug',
      fabric: 'rug',
      body: 'rug',
      soft: 'rug',
      accent: 'rug',
    },
    /** 洁具 / 卫浴：白瓷不是墙、也不是沙发布。
     * 台面槽是唯一「石/瓷」语义槽，白瓷跟着它走比塌成家具灰或墙色更接近实物。
     */
    ceramic: {
      body: 'countertop',
      ceramic: 'countertop',
      rim: 'countertop',
      bowl: 'countertop',
      seat: 'countertop',
      lid: 'countertop',
      tank: 'countertop',
      interior: 'countertop',
      top: 'countertop',
      sink: 'countertop',
      soapTray: 'countertop',
      faucet: 'metalFrame',
      metal: 'metalFrame',
      trim: 'metalFrame',
      handle: 'metalFrame',
      frame: 'metalFrame',
      rack: 'metalFrame',
      base: 'woodDark',
      leg: 'woodDark',
      door: 'cabinetWood',
      drawer: 'cabinetWood',
      panel: 'cabinetWood',
      cabinetDoor: 'cabinetWood',
      cabinetBody: 'cabinetWood',
    },
    /** 家电：外壳 / 门体 / 面板跟 `appliance`，五金跟 `metalFrame`。 */
    appliance: {
      body: 'appliance',
      shell: 'appliance',
      door: 'appliance',
      drawer: 'appliance',
      panel: 'appliance',
      top: 'appliance',
      cooktop: 'appliance',
      hobFrame: 'appliance',
      burner: 'metalFrame',
      trim: 'metalFrame',
      frame: 'metalFrame',
      metal: 'metalFrame',
      handle: 'metalFrame',
      grating: 'metalFrame',
      grille: 'appliance',
      leg: 'woodDark',
      base: 'woodDark',
      interior: 'appliance',
    },
    /** 智能设备：与家电同口径（外壳漆面 + 金属细节）。 */
    device: {
      body: 'appliance',
      shell: 'appliance',
      door: 'appliance',
      drawer: 'appliance',
      panel: 'appliance',
      top: 'appliance',
      trim: 'metalFrame',
      frame: 'metalFrame',
      metal: 'metalFrame',
      handle: 'metalFrame',
      grille: 'appliance',
      stand: 'metalFrame',
      leg: 'woodDark',
      base: 'woodDark',
      interior: 'appliance',
    },
    /** 窗帘：帘布归 `curtain`，轨道 / 挂钩归金属。 */
    curtain: {
      fabric: 'curtain',
      trim: 'curtain',
      accent: 'curtain',
      metal: 'metalFrame',
      frame: 'metalFrame',
      handle: 'metalFrame',
    },
    /** 灯具：灯体 / 支架归金属，灯罩 / 透光罩归软装点缀。 */
    lamp: {
      lampBody: 'metalFrame',
      lampAccent: 'metalFrame',
      body: 'metalFrame',
      base: 'metalFrame',
      metal: 'metalFrame',
      frame: 'metalFrame',
      trim: 'metalFrame',
      lampShade: 'softAccent',
      diffuser: 'softAccent',
      fabric: 'softAccent',
      accent: 'softAccent',
      shell: 'metalFrame',
      stand: 'metalFrame',
    },
    /** 柱体：配墙（跟随墙体）。 */
    pillar: {
      body: 'wall',
      base: 'wall',
      trim: 'wall',
      frame: 'wall',
      paint: 'wall',
    },
    /** 水族箱：柜架是木作，内腔不跟主题。 */
    aquatic: {
      frame: 'cabinetWood',
      shadow: 'woodDark',
      body: 'cabinetWood',
    },
    /** 茶台：木作 + 摆件。 */
    tea: {
      frame: 'furnitureWood',
      panel: 'cabinetWood',
      accent: 'softAccent',
    },
    /** 绿植 / 花艺：只有花盆 / 花箱跟软装点缀，叶片与土壤一律不动。 */
    plant: {
      pot: 'softAccent',
      planter: 'softAccent',
    },
    /** 摆件：底座 / 画框 / 雕件跟软装，叶片不动。 */
    decor: {
      base: 'softAccent',
      frame: 'softAccent',
      accent: 'softAccent',
      vase: 'softAccent',
      pot: 'softAccent',
      planter: 'softAccent',
      shell: 'softAccent',
      plate: 'softAccent',
      figurine: 'softAccent',
      sculpture: 'softAccent',
      trophyMetal: 'metalFrame',
      candle: 'softAccent',
      // 小盆栽这类只有「浅色件 / 深色件」两个 token 的摆件：让它们跟点缀色，
      // 否则整件模型一个槽都映射不到（面板可改，主题却完全不生效）。
      light: 'softAccent',
      dark: 'woodDark',
    },
    /** 餐具器物：主体跟台面（瓷 / 木），托架跟金属。 */
    tableware: {
      body: 'countertop',
      shell: 'countertop',
      rack: 'metalFrame',
      rackWood: 'furnitureWood',
      board: 'furnitureWood',
      mug: 'countertop',
      basket: 'softAccent',
      basketWire: 'metalFrame',
      potBody: 'metalFrame',
      container: 'countertop',
      containerLid: 'countertop',
      frame: 'metalFrame',
      metal: 'metalFrame',
    },
    /** 影音 / 媒体：外壳跟家电，网罩跟软装，支架跟金属。 */
    media: {
      body: 'furnitureWood',
      shell: 'appliance',
      frame: 'furnitureWood',
      grille: 'softAccent',
      stand: 'metalFrame',
      bezel: 'appliance',
      platter: 'metalFrame',
      accent: 'softAccent',
    },
    /** 健身器械：框架 / 配重 / 握把。 */
    fitness: {
      sportFrame: 'metalFrame',
      frame: 'metalFrame',
      weight: 'metalFrame',
      grip: 'softAccent',
      pad: 'sofaFabric',
      body: 'furnitureWood',
      accent: 'softAccent',
      base: 'woodDark',
    },
    /** 儿童：玩具主体跟木作，点缀 / 布艺跟软装。 */
    kids: {
      playBody: 'furnitureWood',
      playAccent: 'softAccent',
      playBall: 'softAccent',
      tentFabric: 'softAccent',
      grip: 'softAccent',
      body: 'furnitureWood',
      frame: 'furnitureWood',
      base: 'woodDark',
      soft: 'softAccent',
    },
    /** 宠物：器具主体跟木作 / 台面，垫子与窝跟软装。 */
    pet: {
      petBody: 'furnitureWood',
      petFrame: 'furnitureWood',
      petBase: 'woodDark',
      petBowl: 'countertop',
      petFood: 'softAccent',
      petPad: 'softAccent',
      pad: 'softAccent',
      litter: 'softAccent',
      rack: 'metalFrame',
      rackWood: 'furnitureWood',
      base: 'woodDark',
      soft: 'softAccent',
    },
  },
)

/** 不参与主题覆盖的角色：透明/发光/水体/屏幕/植被类，强行上色会改变物理观感。 */
const SKIP_ROLES = new Set([
  'glass',
  'glassNeutral',
  'mirror',
  'window',
  'emissive',
  'lit',
  'glow',
  'screen',
  'display',
  'lens',
  'led',
  'poster',
  'water',
  'foliage',
  'foliageLight',
  'foliageSoft',
  'leaf',
  'stem',
  'branch',
  'trunk',
  'flower',
  'flowerCenter',
  'grassTuft',
  'driedBouquet',
  'soil',
  'book',
  'paper',
  'recess',
  'lamp',
  'decorAccent',
  'vehicle',
  'vehicleGlass',
])

const CABINET_FAMILY = new Set(['cabinet', 'joinery', 'woodwork', 'wardrobe', 'shelf', 'kitchen'])
const DEVICE_FAMILY = new Set(['device', 'appliance', 'kitchenAppliance'])

/** 按 itemType 直接锁定的槽位（优先级高于角色）。 */
const TYPE_TO_SLOT: Readonly<Record<string, MaterialThemeSlotId>> = Object.freeze({
  rug: 'rug',
  'round-rug': 'rug',
  curtain: 'curtain',
  // 床 / 沙发 / 椅**不能整件锁一个槽**：床架与木腿会被刷成床品、沙发腿会被刷成布料。
  // 它们改由下面的 `MODEL_ROLE_SLOTS` 按角色拆分（见 `bed` / `chair`）。
  door: 'interiorDoor',
  entrydoor: 'entryDoor',
  wall: 'wall',
  pillar: 'wall',
  beam: 'wall',
  'courtyard-area': 'courtyardStone',
  'courtyard-path': 'courtyardStone',
  'courtyard-fence': 'courtyardWood',
  'courtyard-gate': 'courtyardWood',
  // 兼容旧（驼峰）键：历史草稿 / 外部脚本可能还传这一套。
  courtyardArea: 'courtyardStone',
  courtyardPath: 'courtyardStone',
  courtyardFence: 'courtyardWood',
  courtyardGate: 'courtyardWood',
})

/**
 * 逐模型的「角色 → 槽位」覆写（优先于族表）。
 *
 * 只写「族表给不出正确答案」的模型：床按床架 / 床品拆、椅子布面归点缀、
 * 一体式电视的单一槽其实是机身。
 */
const MODEL_ROLE_SLOTS: Readonly<Record<string, Readonly<Record<string, MaterialThemeSlotId | null>>>> = Object.freeze({
  bed: {
    frame: 'furnitureWood',
    base: 'woodDark',
    shadow: 'woodDark',
    leg: 'woodDark',
    accent: 'softAccent',
    fabric: 'bedding',
    // 其余（mattress / pillow / linen / runner）走族表 → 床品
  },
  chair: {
    fabric: 'softAccent',
    upholstery: 'softAccent',
    seat: 'softAccent',
    cushion: 'softAccent',
    accent: 'softAccent',
    shadow: 'woodDark',
    frame: 'furnitureWood',
    leg: 'furnitureWood',
    metal: 'metalFrame',
  },
  /** 壁挂电视整机只有一个材质槽：它是机身，不是屏面（屏面另有程序化面板）。 */
  tv_standard: { screen: 'appliance' },
  /** 柜类里 `top` 是薄木板而不是石材台面（与档位表的逐模型覆写同口径）。 */
  shelf: { top: 'cabinetWood' },
  nightstand: { top: 'cabinetWood' },
  shoecabinet: { top: 'cabinetWood' },
  sideboard: { top: 'cabinetWood' },
  tvstand: { surface: 'cabinetWood' },
  /** 边几台面是木作，不是石材。 */
  'side-table': { countertop: 'furnitureWood' },
})

/** 该模型是否登记了逐模型角色覆写（含「明确跳过」）。 */
function modelRoleSlot(itemType: string, role: string): MaterialThemeSlotId | null | undefined {
  const slots = MODEL_ROLE_SLOTS[itemType]
  return slots && Object.hasOwn(slots, role) ? slots[role] : undefined
}

export function isApplianceThemeModel(itemType: string): boolean {
  return (
    DEVICE_FAMILY.has(resolveModelFamily(itemType)) || /^(fridge|washer|dryer|oven|microwave|dishwasher)/.test(itemType)
  )
}

/** 庭院对象 → 槽位（草地按 `style` 分，其余按类型）。 */
export function courtyardThemeSlot(itemType: string, style?: string): MaterialThemeSlotId | null {
  if (itemType === 'courtyard-area') {
    return style === 'lawn' || style === 'grass' ? 'courtyardGrass' : 'courtyardStone'
  }
  if (itemType === 'courtyard-path') return 'courtyardStone'
  if (itemType === 'courtyard-fence' || itemType === 'courtyard-gate') return 'courtyardWood'
  return null
}

/**
 * 庭院构件（`garden-*` / `courtyard-*`）按角色落三个室外槽。
 *
 * 植被相关角色一律跳过：庭院主题是「铺装 / 构筑 / 草坪」，不是「给树叶换色」。
 */
function gardenThemeSlotForRole(itemType: string, role: string): MaterialThemeSlotId | null {
  const isLawn = /lawn|grass/i.test(itemType)
  const grassSlot: MaterialThemeSlotId = 'courtyardGrass'
  if (role === 'planter') return 'courtyardWood'
  if (role === 'base' || role === 'dark' || role === 'frame' || role === 'wood' || role === 'accent') {
    return isLawn ? grassSlot : 'courtyardWood'
  }
  if (
    role === 'light' ||
    role === 'surface' ||
    role === 'stone' ||
    role === 'slab' ||
    role === 'top' ||
    role === 'countertop' ||
    role === 'paving' ||
    role === 'body'
  ) {
    return isLawn ? grassSlot : 'courtyardStone'
  }
  return null
}

/**
 * 解析一个模型材质对应的主题槽位；`null` 表示「主题不覆盖这个材质」。
 *
 * @param material 可选的材质快照：用于跳过半透明 / 透射 / 自发光贴图槽
 *   （上游同口径：这类槽上色会把「透明」变「实心」）。
 */
export function modelMaterialThemeSlot(
  itemType: string,
  materialName: string | undefined,
  materialIndex = 0,
  material?: MaterialThemeSlotCandidate | null,
): MaterialThemeSlotId | null {
  // 车辆整族跳过：车漆 / 车窗 / 灯罩来自 `car_tms` 之类的 UV 图集，
  // 主题换色会把整车烘焙一起盖掉。
  const family = resolveModelFamily(itemType)
  if (family === 'vehicle') return null

  if (material) {
    if ((Number(material.transmission) || 0) > 0) return null
    if (material.emissiveMap) return null
    if (material.transparent === true || (typeof material.opacity === 'number' && material.opacity < 1)) return null
  }

  const exact = TYPE_TO_SLOT[itemType]
  if (exact) return exact

  const resolution = resolveModelMaterialRole(itemType, materialName, materialIndex)
  const role = resolution?.role || ''
  // 逐模型覆写优先于「跳过表」：`tv_standard` 的唯一槽叫 `screen` 但其实是机身。
  const perModelSlot = modelRoleSlot(itemType, role)
  if (perModelSlot !== undefined) return perModelSlot
  if (SKIP_ROLES.has(role)) return null

  if (family === 'garden') return gardenThemeSlotForRole(itemType, role)

  // 族内覆写优先：同名的 `interior` / `base` / `seat` / `trim` 在不同族里是不同构件。
  const familySlots = FAMILY_ROLE_SLOTS[family]
  if (familySlots && Object.hasOwn(familySlots, role)) return familySlots[role]

  const mapped = ROLE_TO_SLOT[role]
  if (!mapped) return null

  // 角色是「通用」的，按模型族收敛到更精确的槽位。
  if (mapped === 'furnitureWood' || mapped === 'cabinetWood') {
    if (CABINET_FAMILY.has(family) || itemType.startsWith('kitchen')) return 'cabinetWood'
    if (isApplianceThemeModel(itemType)) return 'appliance'
  }
  if (mapped === 'metalFrame' && isApplianceThemeModel(itemType) && role === 'metal') return 'appliance'
  return mapped
}

/**
 * 该角色在当前族下是否会被主题接管。供检查面板 / 审计判断「这个槽改了会不会生效」。
 */
export function isMaterialThemeMappedRole(itemType: string, role: string): boolean {
  const family = resolveModelFamily(itemType)
  if (family === 'vehicle') return false
  if (SKIP_ROLES.has(role)) return false
  const perModelSlot = modelRoleSlot(itemType, role)
  if (perModelSlot !== undefined) return perModelSlot !== null
  if (family === 'garden') return gardenThemeSlotForRole(itemType, role) !== null
  const familySlots = FAMILY_ROLE_SLOTS[family]
  if (familySlots && Object.hasOwn(familySlots, role)) return familySlots[role] !== null
  return Boolean(ROLE_TO_SLOT[role])
}
