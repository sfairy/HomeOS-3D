/** WebGL 上下文显式释放：forceContextLoss 可能因上下文已丢失而抛错，统一吞掉避免打断卸载流程。 */
export function forceWebGLContextLoss(renderer: { forceContextLoss?: () => void } | null | undefined): boolean {
  if (!renderer?.forceContextLoss) return false
  try {
    renderer.forceContextLoss()
    return true
  } catch {
    /* 上下文可能已丢失 / 渲染器已释放 */
    return false
  }
}
