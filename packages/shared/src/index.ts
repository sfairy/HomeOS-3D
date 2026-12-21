/** `@homeos/shared` 的唯一 barrel 入口（Node / 后端类型 + 跨端纯函数）。新增导出请加到对应域 barrel，别在本文件里直接写 `from './<域>/<文件>'` —— 否则 402 行的上帝 barrel 会原地长回来。 */

export * from './infra/config/index'
export * from './domain/earthquake/index'
export * from './domain/embed/index'
export * from './domain/entity/index'
export * from './infra/errors/index'
export * from './domain/ha/index'
export * from './domain/home/index'
export * from './domain/notification/index'
export * from './infra/observability/index'
export * from './domain/room/index'
export * from './domain/setup/index'
export * from './infra/ws/index'
