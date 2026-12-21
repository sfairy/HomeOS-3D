import type { AxiosResponse } from 'axios'
import { apiDelete, apiGet, apiPatch, apiPost } from '../../../core/http/index'

/** 3D 户型相关的增量接口：**柔光范围局部保存** 与 **配置只读诊断**。
 *
 * `PATCH /studio3d/light-ranges`（对齐上游 `PATCH` 局部保存合约，相对 `/api/v1`）：只提交受影响的灯具键，
 * `base` 用于服务端做乐观冲突检测，`changes` 为变更后的描述符（`null` 表示恢复模型默认）。服务端在草稿事务内
 * 合并、裁剪无效灯具键并维护撤销归档，返回 `{ revision, overrides, archive }`。
 */

/* ── 接口合约类型（3D 柔光范围 / 装饰模型库）这些 DTO 由 studio 的渲染与归一化逻辑和本文件共同消费。 */

/** 一个柔光区域描述符（与后端 `valid_light_region_overrides` 同口径）。 */
export type LightRegionDescriptor = {
  shape: 'circle' | 'square' | 'ellipse' | 'strip'
  width: number
  depth: number
  rotation: number
  softness?: number
  offsetX?: number
  offsetZ?: number
  heightAbove?: number
  heightBelow?: number
  heightMin?: number
  heightMax?: number
  moveCenterEnabled?: boolean
}

/** 草稿里的 `fixtureKey → descriptor`（与上游一致，单层表）。 */
export type LightRegionOverrides = Record<string, LightRegionDescriptor>

/** 兼容旧引用：历史文档里的多层形态，仅保留类型别名。 */
export type LightRegionOverrideStore = Record<string, LightRegionOverrides>

/** 兼容旧引用：历史撤销记录条目类型（当前撤销表为 `fixtureKey → descriptor | null`）。 */
export type LightRangeArchiveEntry = {
  floorId: string
  itemId: string
  previous: LightRegionDescriptor | null
  at: number
}

/** 撤销归档：`fixtureKey → 旧描述符`（`null` 表示原先没有自定义）。 */
export type LightRangeArchiveStore = Record<string, LightRegionDescriptor | null>

/** 柔光范围局部保存（PATCH）请求体。`sceneId` 缺省 / `studio-draft` 表示绘制页草稿。 */
export type StudioLightRangesUpdatePayload = {
  sceneId?: string
  /** 打开编辑器时的基准快照；服务端据此做乐观冲突检测。 */
  base: Record<string, LightRegionDescriptor | null>
  /** 本次修改的灯具键 → 新描述符（`null` 表示恢复模型默认）。至少一条。 */
  changes: Record<string, LightRegionDescriptor | null>
}

/** 柔光范围局部保存结果。 */
export type StudioLightRangesUpdateResult = {
  revision: number
  overrides: LightRegionOverrides
  archive: LightRangeArchiveStore
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function lightRangeErrorMessage(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '照射范围保存失败。'
  const data = payload as Record<string, unknown>
  const detail = data.detail
  if (readText(detail)) return readText(detail)
  if (detail && typeof detail === 'object') {
    const detailData = detail as Record<string, unknown>
    for (const candidate of [detailData.message, detailData.reason]) {
      if (readText(candidate)) return readText(candidate)
    }
  }
  if (readText(data.message)) return readText(data.message)
  return '照射范围保存失败。'
}

/** 局部保存柔光范围。超时会保留 `TimeoutError` 名字，供对话框提示「可以再次保存」。 */
export async function patchStudioLightRanges(
  payload: StudioLightRangesUpdatePayload,
  options: { signal?: AbortSignal } = {},
): Promise<StudioLightRangesUpdateResult> {
  try {
    const response = await apiPatch<StudioLightRangesUpdateResult>('/studio3d/light-ranges', payload, {
      timeout: 15_000,
      signal: options.signal,
    })
    return response.data
  } catch (error: unknown) {
    const failure = error as { code?: unknown; message?: unknown; response?: { status?: number; data?: unknown } }
    if (failure?.code === 'ECONNABORTED' || /timeout/i.test(String(failure?.message || ''))) {
      throw Object.assign(new Error('请求超时'), { name: 'TimeoutError' })
    }
    const status = failure?.response?.status
    throw Object.assign(new Error(lightRangeErrorMessage(failure?.response?.data)), { status })
  }
}

/** 后端装饰模型列表里的一条记录。 */
export type DecorationModel = {
  assetId: string
  name: string
  bytes: number
  createdAt: number
  builtin: boolean
}

/** 单模型的六项结构限制（上游 `uploadLimits`）。字段名与上游一致，改名前先确认前端文案与后端 `model_glb` 的常量仍能对上：这三处显示的数值必须是**同一个**，否则用户会看到「说好 6 万面，5 万面却被拒」。 */
export type DecorationUploadLimits = {
  /** 三角面上限。 */
  triangles: number
  /** 网格部件（图元）上限。 */
  meshParts: number
  /** 节点（含分组）上限。 */
  nodes: number
  /** 贴图张数上限。 */
  images: number
  /** 单张贴图长边（像素）上限。 */
  imageSide: number
  /** 全部贴图的合计像素上限。 */
  imagePixels: number
}

/** 装饰模型库列表 + 上限。 */
export type DecorationLibraryState = {
  models: DecorationModel[]
  totalBytes: number
  /** 库总量上限（字节）。 */
  maxBytes: number
  /** 库内条目数上限。 */
  maxModels: number
  /** 单个文件上限（`maxUploadBytes`；缺省回落 `maxBytes`）。 */
  maxUploadBytes: number
  uploadLimits: DecorationUploadLimits
}

/** 装饰模型接口的基础路径（**相对 `client.ts` 的 `baseURL`**，即不含 `/api/v1`）。写成绝对路径会让 axios 拼成 `/api/v1/api/v1/...` → 404，症状是面板上出现「请求的资源不存在」而接口本身是好的。 */
const DECORATION_MODELS_PATH = '/studio3d/models'

/** 装饰模型库（「自定义」）的接口客户端。两者的失败语义也不同 —— 库的失败要能逐条告诉用户「太大 / 不是 GLB / 数量满了」，因此错误码由 `decorationErrorMessage` 统一分派。 */

/** 列出库里的全部模型（带上限，前端据此禁用上传按钮并提示额度）。 */
export function listStudioModels(): Promise<AxiosResponse<DecorationLibraryState>> {
  return apiGet<DecorationLibraryState>(DECORATION_MODELS_PATH)
}

/** 上传一件 GLB。`modelName` 只做**展示名**：后端会净化（去控制字符、压空白、截断、空名回落「自定义」），因此这里不做重名检查 —— 重名是允许的，assetId 才是身份。 */
export function uploadStudioModel(modelName: string, payload: Blob): Promise<AxiosResponse<DecorationModel>> {
  return apiPost<DecorationModel>(DECORATION_MODELS_PATH, payload, {
    headers: {
      'Content-Type': 'model/gltf-binary',
      'x-model-name': encodeURIComponent(modelName),
    },
    // 上传不参与 5xx 重试：重试会重复落盘，且用户看不到「正在重试」。
    _idempotent: false,
    timeout: 120_000,
  })
}

/** 删除一件模型（`204`，重复删除返回 404）。 */
export function deleteStudioModel(assetId: string): Promise<AxiosResponse<void>> {
  return apiDelete<void>(`${DECORATION_MODELS_PATH}/${encodeURIComponent(assetId)}`)
}
