/** 门面 re-export：实现按职责下沉到 entity-factories-{pinned,registry,init,rest,sub,transport}.ts，调用方 import 路径不变。 */
export { refreshPinnedEntitiesAfterStale } from './entity-factories-pinned'
export { createEntityModeEventRegistry } from './entity-factories-registry'
export { createEntityInitHelpers } from './entity-factories-init'
export { createEntityRestFallbackHelpers } from './entity-factories-rest'
export { createEntitySubscriptionHelpers } from './entity-factories-sub'
export { createEntityTransport } from './entity-factories-transport'
