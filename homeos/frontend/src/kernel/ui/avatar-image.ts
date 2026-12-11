/**
 * 头像工具：把用户选的图片裁成 256×256 JPEG data URI。
 *
 * 为什么在前端裁：后端只接受 256×256、≤128KB 的 JPEG（见
 * `domains/auth/avatar_image.py`）。让后端收原图再裁需要引入图像库、放大攻击面；
 * 前端 canvas 已经是现成的解码 + 缩放器。
 */

/** 后端接受的预设头像（与 `api/auth.py` 的 AVATAR_PRESETS 一致）。 */
export const AVATAR_PRESETS = ['sun', 'moon', 'leaf', 'mountain', 'house', 'cat'] as const

export type AvatarPreset = (typeof AVATAR_PRESETS)[number] | 'custom' | null

/** 头像边长（后端按 SOF 里的高宽逐像素校验）。 */
export const AVATAR_SIZE = 256
/** 编码后上限（含 base64，约 128KB 二进制）。 */
export const AVATAR_MAX_BYTES = 128 * 1024

function approxBytes(dataUrl: string): number {
  const base64 = dataUrl.split(',')[1] || ''
  return Math.floor((base64.length * 3) / 4)
}

/** 解码图片：优先 createImageBitmap（快且不占 DOM），老 Safari 回落到 <img>。 */
async function decodeImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    return await createImageBitmap(file)
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('图片解码失败'))
      image.src = url
    })
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 把图片文件压成后端接受的 JPEG data URI（居中裁切 + 超限降质量）。
 *
 * @throws 当文件不是图片 / 压缩后仍超过上限时抛出（文案可直接展示给用户）
 */
export async function fileToAvatarDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件')
  const source = await decodeImage(file)
  const width = 'width' in source ? source.width : 0
  const height = 'height' in source ? source.height : 0
  if (!width || !height) throw new Error('图片解码失败')
  const canvas = document.createElement('canvas')
  canvas.width = AVATAR_SIZE
  canvas.height = AVATAR_SIZE
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持图片处理')
  // 居中裁切：短边填满画布，长边超出部分平均裁掉
  const scale = Math.max(AVATAR_SIZE / width, AVATAR_SIZE / height)
  const drawWidth = width * scale
  const drawHeight = height * scale
  context.drawImage(source, (AVATAR_SIZE - drawWidth) / 2, (AVATAR_SIZE - drawHeight) / 2, drawWidth, drawHeight)
  if ('close' in source && typeof source.close === 'function') source.close()
  let quality = 0.92
  let dataUrl = canvas.toDataURL('image/jpeg', quality)
  while (approxBytes(dataUrl) > AVATAR_MAX_BYTES && quality > 0.4) {
    quality -= 0.08
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }
  if (approxBytes(dataUrl) > AVATAR_MAX_BYTES) throw new Error('图片压缩后仍超过 128KB，请换一张更小的图')
  return dataUrl
}
