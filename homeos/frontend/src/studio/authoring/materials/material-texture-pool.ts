/**
 * 材质贴图池（上游 `material-texture-pool.js`）。
 *
 * 一张贴图会被**很多**材质引用（同一种木纹铺在地板、柜体、踢脚线上）。池子做两件事：
 *
 * 1. **去重**：按 `textureId` 只建一条 `THREE.Texture`，多个材质共享；
 * 2. **租约**：材质释放时 `release(id)`，引用计数归零才 `dispose`。
 *
 * 只走 `map`（颜色贴图）。法线/粗糙度贴图暂不做：内置材质库都只有一张图，
 * 单图 PBR 在观感上已经足够，而多图会让「8 个采样器上限」提前撞到。
 */

export interface MaterialTextureLease {
  /** 解析后的贴图（加载完成前是 1×1 白图，避免材质编译两次）。 */
  readonly promise: Promise<any>
  release: () => void
}

export interface MaterialTexturePool {
  acquire(three: any, textureId: string): MaterialTextureLease
  /** 预热若干贴图（进入工作台时按可视区域预取）。 */
  preload(three: any, textureIds: string[]): Promise<unknown>
  dispose(): void
}

/** `mat:xxx` → API 路径；`builtin-mat:xxx` → 静态库路径（带 sha 版本）。 */
export function materialTextureURL(textureId: string, builtinFiles?: Map<string, string>): string {
  if (textureId.startsWith('mat:')) return `/api/v1/materials/user/${textureId.slice(4)}`
  const file = builtinFiles?.get(textureId)
  if (file) return `/static/3d-studio/materials/library/${file}`
  // 兜底：`builtin-mat:pale-oak` → `textures/pale-oak.webp`（与 catalog 的命名规则一致）。
  const slug = textureId.startsWith('builtin-mat:') ? textureId.slice('builtin-mat:'.length) : textureId
  return `/static/3d-studio/materials/library/textures/${slug}.webp`
}

export function createMaterialTexturePool({
  requestFrame,
  onError,
}: {
  requestFrame?: () => void
  onError?: (error: unknown, textureId: string) => void
} = {}): MaterialTexturePool {
  const entries = new Map<string, { texture: any; users: number; ready: boolean }>()
  let disposed = false

  function acquire(three: any, textureId: string): MaterialTextureLease {
    let entry = entries.get(textureId)
    if (!entry) {
      const loader = new three.TextureLoader()
      const texture = loader.load(
        materialTextureURL(textureId),
        () => {
          const current = entries.get(textureId)
          if (!current || current.texture !== texture) return
          current.ready = true
          requestFrame?.()
        },
        undefined,
        (error: unknown) => onError?.(error, textureId),
      )
      texture.wrapS = three.RepeatWrapping
      texture.wrapT = three.RepeatWrapping
      texture.colorSpace = three.SRGBColorSpace
      texture.anisotropy = 4
      entry = { texture, users: 0, ready: false }
      entries.set(textureId, entry)
    }
    entry.users += 1
    let released = false
    return {
      promise: Promise.resolve(entry.texture),
      release: () => {
        if (released) return
        released = true
        const current = entries.get(textureId)
        if (!current) return
        current.users -= 1
        if (current.users > 0 || disposed) return
        current.texture.dispose?.()
        entries.delete(textureId)
      },
    }
  }

  return {
    acquire,
    async preload(three: any, textureIds: string[]) {
      const unique = [...new Set(textureIds)].filter((id) => id && !entries.has(id))
      const leases = unique.map((id) => acquire(three, id))
      // 预取只关心「下载开始」：立刻归还租约，让真实材质来持有时计数才有意义。
      leases.forEach((lease) => lease.release())
      return Promise.all(leases.map((lease) => lease.promise))
    },
    dispose() {
      disposed = true
      for (const entry of entries.values()) entry.texture.dispose?.()
      entries.clear()
    },
  }
}
