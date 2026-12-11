import { staticAssetImageSource } from '@/kernel/assets/asset-state'
import { mountDisplayImage } from '../controls/display-images'

export function registerImageComponent(registerComponent: (type: any, def: any) => void) {
  registerComponent('image', {
    render(imageComponent: any, imageRenderEnvironment: any) {
      const imageProperties = imageComponent.properties || {},
        imageSourceUrl = staticAssetImageSource(imageProperties.assetId)
      if (!imageSourceUrl) {
        const missingImageNoticeElement = document.createElement('div')
        return (
          (missingImageNoticeElement.className = 'hb-unknown-component'),
          (missingImageNoticeElement.textContent = '尚未选择图片'),
          missingImageNoticeElement
        )
      }
      const imageElement = document.createElement('img')
      const stopDisplayImageSizing = mountDisplayImage(imageElement, imageSourceUrl)
      imageRenderEnvironment?.cleanup?.(stopDisplayImageSizing)
      return (
        (imageElement.className = 'hb-image-component'),
        (imageElement.alt = imageProperties.alt || imageProperties.label || '图片'),
        (imageElement.draggable = false),
        (imageElement.style.objectFit = 'contain'),
        (imageElement.style.opacity = String(Math.max(0, Math.min(1, Number(imageProperties.opacity ?? 1))))),
        imageElement
      )
    },
  })
}
