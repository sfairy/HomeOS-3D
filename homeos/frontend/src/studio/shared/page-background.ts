/** 页面背景—— studio 侧的**转发门面**。实现在 `@/modules/dashboard/model/page-background`：布局 store 也要用它归一化侧边栏背景，而 store 不能依赖 `studio/**`（否则 3D 子图会被拉进首屏）。 */

export {
  DEFAULT_PAGE_BACKGROUND,
  DEFAULT_PAGE_BACKGROUND_OPACITY,
  PAGE_BACKGROUND_LABEL_LIMIT,
  PAGE_BACKGROUND_LAYOUTS,
  PAGE_BACKGROUND_PRESETS,
  PAGE_BACKGROUND_SOURCES,
  PAGE_BACKGROUND_TYPE,
  createPageBackground,
  isPageBackground,
  normalizePageBackground,
  normalizePageBackgroundOpacity,
  pageBackgroundCss,
  pageBackgroundPreset,
  pageBackgroundPresetSource,
  readPosition,
  samePageBackground,
} from '../../modules/dashboard/model/page-background'

export type {
  PageBackground,
  PageBackgroundConfig,
  PageBackgroundLayout,
  PageBackgroundLegacyPosition,
  PageBackgroundPosition,
  PageBackgroundSource,
} from '../../modules/dashboard/model/page-background'
