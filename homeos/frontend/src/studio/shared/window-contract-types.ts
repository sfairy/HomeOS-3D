/** window 契约字段的类型声明（与 env.d.ts 的 Window 扩展保持同一份口径）。 */

export interface Window {
  /** 外模型是否走延后加载（studio-app 置位，外模型管理器读取）。 */
  externalModelLoadsDeferred?: boolean
  /** 正在释放延后加载的模型：避免同一帧又被排回队列。 */
  __homeosReleasingDeferredModels?: boolean
  /** 把某个外模型类型排进延后加载队列。 */
  __homeosDeferExternalModel?: (modelTypeName: string) => void
  /** 导出家具 JSON 的桥接钩子（由 bridge 侧注入）。 */
  __homeosExportFurnitureJson?: (exportType: string, presets: any) => any
  /** 运行时画像标记（app-boot 写入、渲染侧消费）。 */
  __homeosWallRuntimeProfile?: string
  /** 现场排查入口（light-areas 注入）。 */
  __homeosLightShapeProbe?: () => unknown
  /** Vue 总览条「视角锁定」旗标（display 侧置位、runtime camera-motion 读取）。 */
  __homeosDisplayViewLocked?: boolean
  [key: string]: unknown
}
