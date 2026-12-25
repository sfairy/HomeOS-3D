/** studio 挂 window 的内部契约字段的**全局声明**（读写收口走 `window-contract` 门面）。
 *
 * 与 `window-contract-types.ts`（模块内 `Window` 接口，供门面强转使用）同一份口径，
 * 这里通过 `declare global` 让主应用与 studio 代码里裸写 `window.__homeosXxx` 的调用点保持类型安全。
 */

declare global {
  interface Window {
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
    /** 模块求值期写入的版本标记（app-boot 写入，不随单次引导清理）。 */
    __homeosStudioModuleVersion?: string
    /** plan2 区域灯光调试控制器（region-lights 写入 / 清理）。 */
    __plan2Region?: Record<string, unknown>
    /** plan2 接触阴影调试控制器（contact-shadow-controller 写入）。 */
    __plan2Contact?: Record<string, unknown>
  }
}

export {}
