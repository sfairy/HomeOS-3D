/** 组件模板列表的**缩略图**构建（增量）。用网格而不是单图，是因为「一张图代表六种可选背景」会让用户以为只有一种。 */
import {
  PAGE_BACKGROUND_PRESETS,
  PAGE_BACKGROUND_TYPE,
  pageBackgroundPresetSource,
} from '@/studio/shared/page-background'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'
/** 往预览容器里放缩略图（`preview` 已带 `component-template-preview` 类）。页面背景走六图网格，其余沿用「`thumbnailId` 或 `id` 对应的 jpg」。 */
export function appendTemplatePreview(preview: HTMLElement, template: { id: string; thumbnailId?: string }): void {
  if (template.id === PAGE_BACKGROUND_TYPE) {
    preview.classList.add('page-background-template-preview')
    preview.append(...PAGE_BACKGROUND_PRESETS.map(([presetId]) => presetImage(presetId)))
    return
  }
  const thumbnail = document.createElement('img')
  thumbnail.src = versionedAssetUrl(
    `/static/component-thumbnails/${encodeURIComponent(template.thumbnailId || template.id)}.jpg`,
  )
  // 组件模板列表可能很长：离开视口再解码，避免打开面板瞬间同时解几十张图。
  thumbnail.loading = 'lazy'
  thumbnail.decoding = 'async'
  thumbnail.width = 520
  thumbnail.height = 300
  thumbnail.alt = ''
  preview.append(thumbnail)
}

function presetImage(presetId: string): HTMLImageElement {
  const image = document.createElement('img')
  // 模板卡直接用默认 1600×900 取图（六张都是 landscape），不按卡片盒算比例。
  image.src = pageBackgroundPresetSource(presetId)
  image.loading = 'lazy'
  image.decoding = 'async'
  image.width = 1600
  image.height = 900
  // 装饰图：模板卡片本身已带名称，读屏不需要逐个念出六张背景。
  image.alt = ''
  return image
}
