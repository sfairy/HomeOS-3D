import { applyTextureQuality } from '../render-kit/texture-quality'

/** 画布纹理的「按样式懒生成 + 进程内缓存」。行为等价：调用顺序、失败分支（拿不到 2d 上下文时返回 null 且**不写缓存**）、各向异性取 `min(maxAnisotropy || 1, 8)` 与写缓存时机都与两份原实现逐句一致。 */
export function createCachedCanvasTexture(
  textureByStyle: Map<any, any>,
  threeApi: any,
  style: any,
  { width, height, maxAnisotropy = 1, paint }: any,
) {
  if (textureByStyle.has(style)) {
    return textureByStyle.get(style)
  }

  const canvasElement = document.createElement('canvas')
  canvasElement.width = width
  canvasElement.height = height
  const canvasCtx = canvasElement.getContext('2d')
  if (!canvasCtx) {
    return null
  }
  paint(canvasCtx, canvasElement.width, canvasElement.height)
  const texture = new threeApi.CanvasTexture(canvasElement)
  applyTextureQuality(texture, maxAnisotropy, threeApi.SRGBColorSpace)
  texture.needsUpdate = true
  textureByStyle.set(style, texture)
  return texture
}
