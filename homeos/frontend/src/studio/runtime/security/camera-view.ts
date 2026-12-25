/** 摄像头动态视野渲染器（`camera-view.js`）。镜头前方铺一张扇形着色器网格：半透明底色 + 沿距离推进的双波光带，用楼板墙体做二维射线裁剪，避免视野穿墙；渲染对象挂在 `overlayScene`，不参与拾取、不写深度，只作为环境示意。 */
import { createAnimationCadence } from '../core/animation-work'
import { cameraSourceConfigured } from '../devices/camera/camera'
import { cameraViewSettings, type CameraViewSettings } from './camera-view-settings'
import { isArcWall, projectWallArc, wallArcMetrics, wallChords } from '@/studio/shared/scene/arc'

type Vec3 = readonly [number, number, number]

const CAMERA_VIEW_THEMES: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  default: [5555199, 10611455] as const,
  'warm-wood': [15243554, 16773556] as const,
  'natural-wood': [2137469, 10680022] as const,
  custom: [9756621, 13565938] as const,
})

type CameraWallBox = {
  box: any
  inverse: any
  arc?: any
}

/** 弧墙射线：与内外圆、端点径向、地面/天花求交，命中须落在弧段跨度内。 */
export function arcRayDistance(arc: any, origin: any, direction: any, maxDistance: number) {
  const fromCenterX = origin.x - arc.center.x,
    fromCenterZ = origin.z - arc.center.y
  const consider = (distance: number) => {
    if (!(distance >= 0 && distance < maxDistance)) return
    const height = origin.y + distance * direction.y
    if (height < 0 || height > arc.height) return
    const hit = { x: origin.x + distance * direction.x, y: origin.z + distance * direction.z },
      radial = Math.hypot(hit.x - arc.center.x, hit.y - arc.center.y)
    if (Math.abs(radial - arc.radius) > arc.halfWidth + 1e-7) return
    projectWallArc(hit, arc).distance <= Math.abs(radial - arc.radius) + 1e-7 && (maxDistance = distance)
  }
  const planar = direction.x ** 2 + direction.z ** 2,
    linear = fromCenterX * direction.x + fromCenterZ * direction.z
  for (const sign of [-1, 1]) {
    const discriminant =
      linear * linear -
      planar * (fromCenterX * fromCenterX + fromCenterZ * fromCenterZ - (arc.radius + sign * arc.halfWidth) ** 2)
    planar &&
      discriminant >= 0 &&
      (consider((-linear - Math.sqrt(discriminant)) / planar), consider((-linear + Math.sqrt(discriminant)) / planar))
  }
  for (const endpoint of [arc.start, arc.end]) {
    const endpointX = endpoint.x - arc.center.x,
      endpointY = endpoint.y - arc.center.y
    consider((fromCenterZ * endpointX - fromCenterX * endpointY) / (direction.x * endpointY - direction.z * endpointX))
  }
  direction.y && (consider(-origin.y / direction.y), consider((arc.height - origin.y) / direction.y))
  return maxDistance
}

type CameraViewEntry = {
  mesh: any
  local: any
  bounds: any
  model?: any
  anchor?: any
  settings?: CameraViewSettings
  walls?: CameraWallBox[]
  signature?: string
  invalid?: boolean
}

type CameraViewSyncOptions = {
  bindings?: any[]
  enabled?: boolean
  target?: string
  editing?: boolean
  floorId?: string
  style?: string
}

type CameraViewHost = {
  THREE: any
  modelRoot?: any
  sceneRevision?: any
  overlayScene?: any
  document?: any
  worldPoint?: (floorId: string, x: number, y: number, elevation: number) => any
  requestEffectRender?: () => void
  requestRender?: () => void
}

function createCameraViewMaterial(THREE: any) {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      tint: { value: new THREE.Color() },
      shine: { value: new THREE.Color() },
      alpha: { value: 0 },
      halfAngle: { value: 0 },
      phase: { value: -1 },
    },
    vertexShader: `
      varying vec2 p;
      void main() {
        p = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 p;
      uniform vec3 tint, shine;
      uniform float alpha, halfAngle, phase;
      void main() {
        float d = length(p);
        float a = abs(atan(p.x, max(p.y, .00001))) / halfAngle;
        float edge = (1. - a) * d;
        float w = max(.001, fwidth(d));
        float mask = smoothstep(-.001, .006, edge) * (1. - smoothstep(.992 - w, 1., d));
        float face = (.58 - .36*d) * (1. - smoothstep(.49, 1., d)) * (.86 + .14*cos(a*3.14159));
        float rim = .29 * exp(-abs(edge - .003)*230.) * (1. - smoothstep(.16, 1., d));
        float crest = 0., trail = 0.;
        if (phase >= 0.) for (int j=0; j<2; j++) {
          float f = fract(phase + float(j)*.5);
          float life = smoothstep(.02, .16, f) * (1. - smoothstep(.59, 1., f));
          float delta = d - f;
          crest += life * exp(-abs(delta)/(.0028 + w*.47));
          trail += life * exp(-abs(delta)*mix(19., 96., step(0., delta)));
        }
        float intensity = (crest*.68 + trail*.28) * (1. - smoothstep(.76, 1., a));
        float nearLens = 1. - smoothstep(0., .085, d);
        vec3 col = mix(tint, shine, clamp(crest*.94 + trail*.26 + rim + .34*nearLens, 0., 1.));
        gl_FragColor = vec4(col, mask * min(1., alpha*(face + rim + intensity + .15*nearLens)));
        #include <colorspace_fragment>
      }`,
  })
  material.forceSinglePass = true
  return material
}

/** 读取当前楼层的墙体并生成射线裁剪用的盒体（墙局部坐标 + 逆矩阵）。 */
function collectCameraViewWalls(host: CameraViewHost, floorId: string): CameraWallBox[] {
  const { THREE } = host
  const floorScene = host.document?.floors.find((floor: any) => floor.id === floorId)?.scene
  const walls: CameraWallBox[] = [],
    pixelsPerMeter = floorScene?.calibration?.pixelsPerMeter || 100
  for (const wall of floorScene?.walls || []) {
    const toWorldPlan = (point: any) => {
        const world = host.worldPoint?.(floorId, point.x, point.y, 0)
        return world ? { x: world.x, y: world.z } : null
      },
      isArc = isArcWall(wall),
      halfThickness = (wall.thickness ?? floorScene.settings?.wallThickness ?? 0.12) / 2,
      worldStartPlan = toWorldPlan(wall.start),
      worldEndPlan = toWorldPlan(wall.end),
      arc =
        isArc && worldStartPlan && worldEndPlan
          ? {
              ...wallArcMetrics({ start: worldStartPlan, end: worldEndPlan, arcBulge: wall.arcBulge }),
              halfWidth: halfThickness,
              height: wall.height ?? floorScene.settings?.wallHeight ?? 2.8,
            }
          : null
    for (const { start, end, height, sag = 0 } of isArc ? wallChords(wall, pixelsPerMeter, 0.024) : [wall]) {
      const worldStart = host.worldPoint?.(floorId, start.x, start.y, 0)
      const worldEnd = host.worldPoint?.(floorId, end.x, end.y, 0)
      if (!worldStart || !worldEnd || worldStart.distanceToSquared(worldEnd) < 1e-10) continue
      const chordLength = worldStart.distanceTo(worldEnd),
        paddedHalf = halfThickness + sag / pixelsPerMeter,
        endPad = arc ? (halfThickness * chordLength) / (2 * arc.radius) : 0,
        wallBox = new THREE.Box3(
          new THREE.Vector3(-endPad, 0, -paddedHalf),
          new THREE.Vector3(
            chordLength + endPad,
            height ?? wall.height ?? floorScene.settings?.wallHeight ?? 2.8,
            paddedHalf,
          ),
        ),
        wallDirection = worldEnd.sub(worldStart).normalize(),
        upAxis = new THREE.Vector3(0, 1, 0),
        wallInverse = new THREE.Matrix4()
          .makeBasis(wallDirection, upAxis, wallDirection.clone().cross(upAxis))
          .setPosition(worldStart)
          .invert()
      walls.push({ box: wallBox, inverse: wallInverse, arc })
    }
  }
  return walls
}

/** 生成镜头局部坐标下的扇形几何：逐射线裁剪到墙体 / 地面，UV 归一化到距离。 */
function buildCameraViewGeometry(THREE: any, worldMatrix: any, settings: CameraViewSettings, walls: CameraWallBox[]) {
  const { viewAngle, viewDistance } = settings,
    segmentCount = Math.max(32, Math.ceil(viewAngle * 2)),
    lensWorldPoint = new THREE.Vector3().setFromMatrixPosition(worldMatrix),
    ray = new THREE.Ray(),
    hitPoint = new THREE.Vector3(),
    rayDirection = new THREE.Vector3(),
    nearWalls = walls.filter(
      ({ box, inverse }) => box.distanceToPoint(hitPoint.copy(lensWorldPoint).applyMatrix4(inverse)) < viewDistance,
    ),
    positions: number[] = [0, 0, 0],
    uvs: number[] = [0, 0],
    indices: number[] = []
  for (let segmentIndex = 0; segmentIndex <= segmentCount; segmentIndex += 1) {
    const angle = (segmentIndex / segmentCount - 0.5) * viewAngle * (Math.PI / 180),
      directionX = Math.sin(angle),
      directionZ = Math.cos(angle)
    rayDirection.set(directionX, 0, directionZ).transformDirection(worldMatrix)
    let distance = viewDistance
    if (rayDirection.y < 0 && lensWorldPoint.y > 0) distance = Math.min(distance, -lensWorldPoint.y / rayDirection.y)
    for (const { box, inverse, arc } of nearWalls) {
      ray.set(lensWorldPoint, rayDirection).applyMatrix4(inverse)
      if (ray.intersectBox(box, hitPoint))
        distance = arc
          ? arcRayDistance(arc, lensWorldPoint, rayDirection, distance)
          : Math.min(distance, ray.origin.distanceTo(hitPoint))
    }
    positions.push(directionX * distance, 0, directionZ * distance)
    uvs.push((directionX * distance) / viewDistance, (directionZ * distance) / viewDistance)
    if (segmentIndex) indices.push(0, segmentIndex, segmentIndex + 1)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  return geometry
}

/** 创建摄像头视野控制器。`findCamera(root, revision, binding)` 返回绑定对应的摄像头模型节点；`isVisible(model, localSphere)` 用视锥剔除防止视野网格在镜头外仍被绘制。 */
export function createCameraViews(
  host: CameraViewHost,
  {
    findCamera,
    isVisible,
    wake,
  }: {
    findCamera: (modelRoot: any, sceneRevision: any, binding: any) => any
    isVisible: (model: any, localSphere: any) => boolean
    wake: () => void
  },
) {
  const { THREE } = host,
    viewEntries = new Map<string, CameraViewEntry>(),
    cadence = createAnimationCadence(),
    reducedMotionQuery =
      typeof globalThis.matchMedia === 'function'
        ? globalThis.matchMedia('(prefers-reduced-motion: reduce)')
        : undefined
  let syncArgs: (CameraViewSyncOptions & { enabled?: boolean }) | undefined,
    cachedRoot: any,
    cachedRevision: any,
    cachedFloorId: string | undefined,
    cachedWalls: CameraWallBox[] | null = null,
    animating = false,
    disposed = false

  function requestCameraViewRender() {
    host.requestEffectRender ? host.requestEffectRender() : host.requestRender?.()
    wake()
  }
  function resetReducedMotion() {
    if (!viewEntries.size) return
    cadence.reset()
    requestCameraViewRender()
  }
  reducedMotionQuery?.addEventListener('change', resetReducedMotion)

  function disposeEntry(mesh: any) {
    mesh.removeFromParent()
    mesh.geometry.dispose()
    mesh.material.dispose()
  }

  function syncCameraViews(syncOptions: CameraViewSyncOptions) {
    if (disposed) return
    syncArgs = syncOptions
    const { bindings = [], enabled, target, editing, floorId, style } = syncOptions,
      cameraSceneChanged =
        cachedRoot !== host.modelRoot || cachedRevision !== host.sceneRevision || cachedFloorId !== floorId
    if (cameraSceneChanged) {
      cachedRoot = host.modelRoot
      cachedRevision = host.sceneRevision
      cachedFloorId = floorId
      cachedWalls = null
    }
    const matchedBindingIds = new Set<string>()
    let changed = false,
      hiddenCount = 0
    if (enabled && host.overlayScene)
      for (const binding of bindings) {
        if (binding.floorId !== floorId || (editing ? !target : !cameraSourceConfigured(binding))) continue
        const settings = cameraViewSettings(binding)
        if (!settings.viewEnabled) continue
        const shouldHide = settings.viewTransparency === 100 || Boolean(target && target !== 'camera:' + binding.id)
        let entry = viewEntries.get(binding.id)
        if (shouldHide) {
          if (!entry || cameraSceneChanged || hiddenCount >= 8) continue
        }
        const model = findCamera(cachedRoot, cachedRevision, binding),
          anchor = model?.userData.cameraLensAnchor
            ? model
            : model?.children.find((child: any) => child.userData.cameraLensAnchor)
        if (!anchor) continue
        matchedBindingIds.add(binding.id)
        if (shouldHide) {
          if (!entry || entry.model !== model || entry.anchor !== anchor) {
            matchedBindingIds.delete(binding.id)
            continue
          }
          hiddenCount += 1
          entry.mesh.parent && (entry.mesh.removeFromParent(), (entry.mesh.visible = false), (changed = true))
          continue
        }
        if (entry && !entry.mesh.parent) {
          host.overlayScene.add(entry.mesh)
          changed = true
        }
        if (!entry) {
          const mesh = new THREE.Mesh(new THREE.BufferGeometry(), createCameraViewMaterial(THREE))
          mesh.name = 'camera-view-' + binding.id
          mesh.raycast = () => {}
          mesh.matrixAutoUpdate = false
          mesh.userData.environmentEffect = true
          mesh.visible = false
          host.overlayScene.add(mesh)
          entry = {
            mesh,
            local: new THREE.Matrix4(),
            bounds: new THREE.Sphere(),
          }
          viewEntries.set(binding.id, entry)
        }
        const { mesh, local } = entry
        local.makeTranslation(...(anchor.userData.cameraLensAnchor as Vec3))
        if (anchor !== model) {
          if (anchor.matrixAutoUpdate) anchor.updateMatrix()
          local.premultiply(anchor.matrix)
          const anchorWorldPoint = new THREE.Vector3().setFromMatrixPosition(local)
          local.extractRotation(anchor.matrix).setPosition(anchorWorldPoint)
        }
        const themeSignature = [style, settings.viewAnimated, settings.viewTransparency].join('/')
        if (themeSignature !== entry.signature) {
          const [tintHex, shineHex] = CAMERA_VIEW_THEMES[String(style || 'default')] ?? CAMERA_VIEW_THEMES.default,
            uniforms = mesh.material.uniforms
          uniforms.tint.value.setHex(tintHex)
          uniforms.shine.value.setHex(shineHex)
          uniforms.alpha.value = (100 - settings.viewTransparency) / 65
          entry.signature = themeSignature
          changed = true
        }
        cachedWalls ??= collectCameraViewWalls(host, floorId || '')
        if (
          !entry.settings ||
          entry.walls !== cachedWalls ||
          entry.settings.viewAngle !== settings.viewAngle ||
          entry.settings.viewDistance !== settings.viewDistance
        )
          entry.invalid = true
        Object.assign(entry, {
          model,
          anchor,
          settings,
          walls: cachedWalls,
        })
        changed = updateCameraViewMesh(entry) || changed
      }
    for (const [bindingId, staleEntry] of viewEntries)
      if (!matchedBindingIds.has(bindingId)) {
        disposeEntry(staleEntry.mesh)
        viewEntries.delete(bindingId)
        changed = true
      }
    if (viewEntries.size === hiddenCount) {
      animating = false
      cadence.reset()
    }
    if (changed) requestCameraViewRender()
  }

  const worldMatrix = new THREE.Matrix4()
  function updateCameraViewMesh(entry: CameraViewEntry) {
    const { model, mesh, bounds, local, settings } = entry
    model.updateWorldMatrix(true, false)
    worldMatrix.multiplyMatrices(model.matrixWorld, local)
    if (!entry.invalid && worldMatrix.equals(mesh.matrix)) return false
    mesh.matrix.copy(worldMatrix)
    mesh.matrixWorldNeedsUpdate = true
    mesh.geometry.dispose()
    mesh.geometry = buildCameraViewGeometry(THREE, worldMatrix, settings!, entry.walls || [])
    bounds.copy(mesh.geometry.boundingSphere).applyMatrix4(local)
    mesh.material.uniforms.halfAngle.value = (settings!.viewAngle * Math.PI) / 360
    entry.invalid = false
    return true
  }

  function tickCameraViews(nowMs: number) {
    if (!syncArgs?.enabled || disposed) return
    if (cachedRoot !== host.modelRoot || cachedRevision !== host.sceneRevision) syncCameraViews(syncArgs)
    let changed = false
    animating = false
    const cadenceTicked = cadence.take(nowMs) !== null
    for (const entry of viewEntries.values()) {
      const { model, mesh, bounds, settings } = entry
      if (!mesh.parent) continue
      changed = updateCameraViewMesh(entry) || changed
      const visible = isVisible(model, bounds)
      if (mesh.visible !== visible) {
        mesh.visible = visible
        changed = true
      }
      if (!visible) continue
      const shouldAnimate = settings!.viewAnimated && !reducedMotionQuery?.matches
      animating ||= shouldAnimate
      const phase = mesh.material.uniforms.phase
      if (shouldAnimate && (cadenceTicked || phase.value < 0)) {
        phase.value = (nowMs % 3200) / 3200
        changed = true
      } else if (!shouldAnimate && phase.value >= 0) {
        phase.value = -1
        changed = true
      }
    }
    if (!animating) cadence.reset()
    if (changed) requestCameraViewRender()
  }

  return {
    sync: syncCameraViews,
    tick: tickCameraViews,
    nextDelay: (nowMs: number) => (animating ? cadence.nextDelay(nowMs) : Infinity),
    dispose() {
      disposed = true
      animating = false
      reducedMotionQuery?.removeEventListener('change', resetReducedMotion)
      for (const { mesh } of viewEntries.values()) disposeEntry(mesh)
      viewEntries.clear()
      syncArgs = cachedRoot = undefined
      cachedWalls = null
    },
  }
}

/** 按楼层 + 模型 ID 索引场景里的摄像头模型（对应上游 stage 的 `tc()`）。场景根或 revision 变化时清空缓存；`environmentModelType === 'camera'` 由场景装配写入。 */
export function createCameraModelLookup() {
  let cachedRoot: any,
    cachedRevision: any,
    modelsByKey = new Map<string, any>()
  const keyOf = (floorId: any, modelId: any) => JSON.stringify([floorId, modelId])
  return (modelRoot: any, sceneRevision: any, binding: any) => {
    if (cachedRoot !== modelRoot || cachedRevision !== sceneRevision) {
      cachedRoot = modelRoot
      cachedRevision = sceneRevision
      modelsByKey = new Map()
      modelRoot?.traverse((sceneObject: any) => {
        if (sceneObject.userData?.environmentModelType !== 'camera') return
        let resolvedFloorId = sceneObject.userData.environmentFloorId
        for (
          let ancestorObject = sceneObject.parent;
          resolvedFloorId == null && ancestorObject;
          ancestorObject = ancestorObject.parent
        )
          resolvedFloorId = ancestorObject.userData.environmentFloorId
        modelsByKey.set(keyOf(resolvedFloorId, sceneObject.userData.environmentModelId), sceneObject)
      })
    }
    return modelsByKey.get(keyOf(binding.floorId, binding.modelId))
  }
}
