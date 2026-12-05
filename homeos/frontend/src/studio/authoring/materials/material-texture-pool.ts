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
  /** 贴图**加载完成**后才 resolve（不是「已创建」）。 */
  readonly promise: Promise<any>
  release: () => void
}

export interface MaterialTexturePool {
  acquire(three: any, textureId: string): MaterialTextureLease
  /** 预热若干贴图（进入工作台时按可视区域预取）。 */
  preload(three: any, textureIds: string[]): Promise<unknown>
  dispose(): void
}

/** 内置材质库的静态路径：`builtin-mat:pale-oak` → `textures/pale-oak.webp`。 */
export function materialTextureURL(
  textureId: string,
  builtinFiles?: Map<string, string>,
  builtinVersions?: Map<string, string> | null,
): string {
  if (textureId.startsWith('mat:')) return `/api/v1/materials/user/${textureId.slice(4)}`
  const version = builtinVersions?.get(textureId)
  const suffix = version ? `?v=${version}` : ''
  const file = builtinFiles?.get(textureId)
  if (file) return `/static/3d-studio/materials/library/${file}${suffix}`
  // 兜底：`builtin-mat:pale-oak` → `textures/pale-oak.webp`（与 catalog 的命名规则一致）。
  const slug = textureId.startsWith('builtin-mat:') ? textureId.slice('builtin-mat:'.length) : textureId
  return `/static/3d-studio/materials/library/textures/${slug}.webp${suffix}`
}

/**
 * 内置纹理的 `sha256` 版本号（懒加载一次）。
 *
 * 内置纹理重新生成后路径不变，不带版本号时浏览器会继续命中文档缓存里的旧图 ——
 * 现场表现就是「材质库换了一批图，3D 里还是旧的」。后端 API 的 `url` 已带
 * `?v=<sha16>`，这条路径（3D 内部的贴图池）此前绕过了它。
 */
let builtinVersionById: Map<string, string> | null = null
let builtinVersionRequested = false

function requestBuiltinVersions(): void {
  if (builtinVersionRequested || builtinVersionById) return
  builtinVersionRequested = true
  const fetcher = (globalThis as { fetch?: typeof fetch }).fetch
  if (!fetcher) return
  void fetcher('/static/3d-studio/materials/library/catalog.json', { cache: 'no-store' })
    .then((response) => (response.ok ? response.json() : null))
    .then((payload: any) => {
      const materials = Array.isArray(payload?.materials) ? payload.materials : []
      const versions = new Map<string, string>()
      for (const item of materials) {
        if (typeof item?.id === 'string' && typeof item?.sha256 === 'string' && item.sha256) {
          versions.set(item.id, item.sha256.slice(0, 16))
        }
      }
      builtinVersionById = versions
    })
    .catch(() => {
      /* 目录拉不到：退回无版本 URL，不影响渲染 */
    })
}

function builtinVersions(): Map<string, string> | null {
  if (!builtinVersionById) requestBuiltinVersions()
  return builtinVersionById
}

interface PoolEntry {
  texture: any
  users: number
  ready: boolean
  resolve: (texture: any) => void
  reject: (error: unknown) => void
  promise: Promise<any>
}

export function createMaterialTexturePool({
  requestFrame,
  onError,
}: {
  requestFrame?: () => void
  onError?: (error: unknown, textureId: string) => void
} = {}): MaterialTexturePool {
  const entries = new Map<string, PoolEntry>()
  let disposed = false

  function acquire(three: any, textureId: string): MaterialTextureLease {
    let entry = entries.get(textureId)
    if (!entry) {
      // 加载完成、失败、被取消都只结算一次；`TextureLoader.load` 的 onError 不会给纹理，
      // 这里把它转成一个 reject，让调用方能退回基色（而不是静默拿一张空图）。
      let settleResolve: (texture: any) => void = () => {}
      let settleReject: (error: unknown) => void = () => {}
      const loadPromise = new Promise<any>((resolve, reject) => {
        settleResolve = resolve
        settleReject = reject
      })
      const loader = new three.TextureLoader()
      const texture = loader.load(
        materialTextureURL(textureId, undefined, builtinVersions()),
        (loaded: any) => {
          const current = entries.get(textureId)
          if (!current || current.texture !== loaded) return
          current.ready = true
          settleResolve(loaded)
          requestFrame?.()
        },
        undefined,
        (error: unknown) => {
          // 失败的条目立即从池里摘掉：下次 acquire 会重新下载，而不是永远拿一个坏条目。
          if (entries.get(textureId) === entry) entries.delete(textureId)
          onError?.(error, textureId)
          settleReject(error)
        },
      )
      texture.wrapS = three.RepeatWrapping
      texture.wrapT = three.RepeatWrapping
      texture.colorSpace = three.SRGBColorSpace
      // 与程序化细节图 / 石材板同一口径（8，纹理内部还会按设备上限再夹一次）。
      texture.anisotropy = 8
      entry = {
        texture,
        users: 0,
        ready: false,
        resolve: settleResolve,
        reject: settleReject,
        promise: loadPromise,
      }
      entries.set(textureId, entry)
    }
    entry.users += 1
    let released = false
    return {
      promise: entry.promise,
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
      const pending = [...new Set(textureIds)].filter((id) => id && !entries.has(id)).map((id) => acquire(three, id))
      // 预取要**持有**租约，直到下载真正结束：早期实现立刻 `release()`，
      // 引用计数归零会把还在下载的条目 dispose 掉，预取等于什么都没做。
      try {
        return await Promise.all(pending.map((lease) => lease.promise))
      } finally {
        for (const lease of pending) lease.release()
      }
    },
    dispose() {
      disposed = true
      for (const entry of entries.values()) entry.texture.dispose?.()
      entries.clear()
    },
  }
}
