/** studio 挂在 window 上的内部契约收口：读写、声明类型、清理全部只从这里进出。
 *
 * 这些字段是 studio 各子系统之间的「桥接钩子」（外模型延后加载、家具导出、灯光排查探针等），
 * 生命周期由引导方管理；统一收口后调用点不再各自 `window.__homeosXxx`，清理配对
 * （render-pipeline 的 delete 段）也只在 `clearBootWindowContract` 一处维护。
 *
 * 纯读写包装，无运行时副作用；`__homeosStudioModuleVersion` 是模块求值期写入的版本标记，
 * 不随本次引导产生，不在清理范围。
 */

import type { Window as HomeosWindow } from './window-contract-types'

const win = () => window as unknown as HomeosWindow

/** 外模型延后加载：studio-app 置位、外模型管理器读取。 */
export function setExternalModelLoadsDeferred(value: boolean): void {
  win().externalModelLoadsDeferred = value
}

export function getExternalModelLoadsDeferred(): boolean | undefined {
  return win().externalModelLoadsDeferred
}

/** 正在释放延后加载的模型：避免同一帧又被排回队列。 */
export function markReleasingDeferredModels(value: boolean): void {
  win().__homeosReleasingDeferredModels = value
}

export function getReleasingDeferredModels(): boolean | undefined {
  return win().__homeosReleasingDeferredModels
}

/** 把某个外模型类型排进延后加载队列（由 app-boot 注入实现）。 */
export function setDeferExternalModel(fn: ((modelTypeName: string) => void) | undefined): void {
  win().__homeosDeferExternalModel = fn
}

export function getDeferExternalModel(): ((modelTypeName: string) => void) | undefined {
  return win().__homeosDeferExternalModel
}

/** 导出家具 JSON 的桥接钩子（由 bridge 侧注入）。 */
export function setExportFurnitureJson(fn: ((exportType: string, presets: any) => any) | undefined): void {
  win().__homeosExportFurnitureJson = fn
}

export function getExportFurnitureJson(): ((exportType: string, presets: any) => any) | undefined {
  return win().__homeosExportFurnitureJson
}

/** 运行时画像标记（app-boot 写入、渲染侧消费）。 */
export function setWallRuntimeProfile(value: string | undefined): void {
  win().__homeosWallRuntimeProfile = value
}

/** 现场排查入口（light-areas 注入）。 */
export function setLightShapeProbe(fn: (() => unknown) | undefined): void {
  win().__homeosLightShapeProbe = fn
}

export function getLightShapeProbe(): (() => unknown) | undefined {
  return win().__homeosLightShapeProbe
}

/** Vue 总览条「视角锁定」旗标（display 侧置位、runtime camera-motion 读取）。 */
export function getDisplayViewLocked(): boolean | undefined {
  return win().__homeosDisplayViewLocked
}

/** 引导期写入、随引导结束必须清掉的字段（render-pipeline 的 delete 段走这里，配对不切断）。 */
export function clearBootWindowContract(): void {
  const contract = win() as Record<string, unknown>
  delete contract.__homeosWallRuntimeProfile
  delete contract.__homeosDeferExternalModel
  delete contract.__homeosReleasingDeferredModels
  delete contract.__homeosExportFurnitureJson
  delete contract.externalModelLoadsDeferred
}
