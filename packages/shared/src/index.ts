/** `@homeos/shared` 的唯一 barrel 入口（Node / 后端类型 + 跨端纯函数）。新增导出请加到对应域 barrel，别在本文件里直接写 `from './<域>/<文件>'` —— 否则 402 行的上帝 barrel 会原地长回来。 */

export * from './config/index'
export * from './earthquake/index'
export * from './embed/index'
export * from './entity/index'
export * from './errors/index'
export * from './ha/index'
export * from './home/index'
export * from './notification/index'
export * from './observability/index'
export * from './room/index'
export * from './setup/index'
export * from './ws/index'
