/** 描边懒加载入口：独立动态 chunk 目标，避免与 `environment-scene` 共享静态依赖时生成纯转发壳。 */

import { createScreenOutlines } from './environment-halos'

export function createScreenOutlinesEntry(options: any) {
  return createScreenOutlines(options)
}
