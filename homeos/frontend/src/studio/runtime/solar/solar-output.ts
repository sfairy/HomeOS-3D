import { isPrimaryExtra } from './solar-binding'

export interface SolarOutputState {
  text: string
  active: boolean
}

export function solarOutput(device: Record<string, any>, states: any): SolarOutputState | null {
  const entityId = device.animationEntityId
  if (!device.deviceId || !entityId || !device.extraControls?.some((control: any) => isPrimaryExtra(control) && control.entityId === entityId))
    return null
  const entry = states instanceof Map ? states.get(entityId) : states?.[entityId],
    payload = entry?.newState || entry
  if (entry?.available === false || payload?.available === false) return null
  if (entityId.startsWith('binary_sensor.'))
    return ['on', 'off'].includes(payload?.state) ? { text: '', active: payload.state === 'on' } : null
  const unit = payload?.attributes?.unit_of_measurement ?? payload?.unit_of_measurement,
    numeric = Number(payload?.state)
  if (!['W', 'kW', 'MW'].includes(unit) || !String(payload?.state ?? '').trim() || !Number.isFinite(numeric)) return null
  const watts = numeric * (unit === 'MW' ? 1e6 : unit === 'kW' ? 1e3 : 1)
  return {
    text: device.solarLabel ? numeric + ' ' + unit : '',
    active: device.animationEnabled !== false && watts > (device.solarThreshold ?? 0),
  }
}

export function createSolarOutput(THREE: any, modelRoot: any) {
  let surfaceNode: any
  modelRoot?.traverse?.((node: any) => {
    if (node.userData?.solarSurface) surfaceNode = node
  })
  if (!surfaceNode) return null
  const [surfaceWidth, surfaceLength, tilt, offsetY, offsetNormal] = surfaceNode.userData.solarSurface,
    material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      uniforms: { phase: { value: 0 }, tint: { value: new THREE.Color() } },
      vertexShader:
        'varying vec2 pos; void main(){pos=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
      fragmentShader:
        'varying vec2 pos; uniform float phase; uniform vec3 tint; void main(){float a=1.-smoothstep(.0,.12,abs(pos.x+.18*pos.y-phase));gl_FragColor=vec4(tint,.34*a);}',
    }),
    sweep = new THREE.Mesh(new THREE.PlaneGeometry(surfaceWidth, surfaceLength), material)
  sweep.rotation.x = tilt - Math.PI / 2
  sweep.position.set(
    0,
    offsetY + offsetNormal * Math.cos(tilt),
    offsetNormal * Math.sin(tilt),
  )
  const canvas = document.createElement('canvas')
  canvas.width = 384
  canvas.height = 96
  const context = canvas.getContext('2d')
  if (!context) return null
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false, toneMapped: false }))
  label.position.y = offsetY + (surfaceLength * Math.sin(tilt)) / 2 + 0.33
  label.scale.set(1.24, 0.31, 1)
  for (const node of [sweep, label]) {
    node.visible = false
    node.raycast = () => {}
    node.userData.environmentEffect = true
    surfaceNode.add(node)
  }
  let lastText = ''
  return {
    sweep,
    sync(device: Record<string, any>, states: any, enabled: boolean) {
      const output = enabled ? solarOutput(device, states) : null,
        text = output?.text || '',
        active = !!output?.active,
        color = device.solarColor || '#55caff',
        changed =
          lastText !== text ||
          active !== sweep.visible ||
          material.uniforms.tint.value.getHexString() !== color.slice(1).toLowerCase()
      material.uniforms.tint.value.set(color)
      sweep.visible = active
      label.visible = !!text
      if (text && lastText !== text) {
        context.clearRect(0, 0, 384, 96)
        context.fillStyle = 'rgba(13,26,42,.9)'
        context.beginPath()
        context.roundRect(0, 0, 384, 96, 32)
        context.fill()
        context.fillStyle = '#edfcff'
        context.font = '600 56px system-ui'
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillText(text, 192, 48, 350)
        texture.needsUpdate = true
      }
      lastText = text
      return changed
    },
    tick(nowMs: number, reducedMotion?: boolean) {
      if (!sweep.visible && !label.visible) return false
      material.uniforms.phase.value = reducedMotion ? 0.59 : ((nowMs % 5200) / 5200) * 1.6 - 0.2
      return sweep.visible
    },
    dispose() {
      surfaceNode.remove(sweep, label)
      sweep.geometry.dispose()
      material.dispose()
      texture.dispose()
      label.material.dispose()
    },
  }
}


/**
 * 舞台侧光伏板发电效果管理器：按 `(floorId, modelId)` 找到带 `solarSurface` 的模型，
 * 每个面板挂一份扫光 + 功率标签，跟随设备状态刷新。
 */
export function createSolarOutputs(THREE: any, requestFrame: () => void = () => {}) {
  const entries = new Map<string, { model: any; controller: any }>()
  let disposed = false,
    reducedMotionQuery: MediaQueryList | null = null
  const keyOf = (floorId: any, modelId: any) => JSON.stringify([floorId || '', modelId || ''])
  function disposeEntry(entry: { controller: any }) {
    entry.controller.dispose?.()
  }
  return {
    sync({
      root,
      bindings = [],
      states = {},
      enabled = true,
    }: {
      root: any
      revision?: any
      bindings?: any[]
      states?: any
      enabled?: boolean
    }) {
      if (disposed) return
      const modelsByKey = new Map<string, any>()
      root?.traverse?.((node: any) => {
        if (node.userData?.environmentModelType !== 'solar-panel') return
        if (!node.userData?.solarSurface && !node.children?.some?.((child: any) => child.userData?.solarSurface))
          return
        let floorId = node.userData.environmentFloorId
        for (let ancestor: any = node.parent; floorId == null && ancestor; ancestor = ancestor.parent)
          floorId = ancestor.userData?.environmentFloorId
        const modelId = node.userData.environmentModelId
        if (modelId == null) return
        modelsByKey.set(keyOf(floorId, modelId), node)
      })
      const activeKeys = new Set<string>()
      let shouldRequestFrame = false
      for (const binding of bindings) {
        const key = keyOf(binding.floorId, binding.modelId),
          model = modelsByKey.get(key)
        if (!model) continue
        activeKeys.add(key)
        let entry = entries.get(key)
        if (entry?.model !== model) {
          entry && disposeEntry(entry)
          const controller = createSolarOutput(THREE, model)
          if (!controller) {
            entries.delete(key)
            continue
          }
          entry = { model, controller }
          entries.set(key, entry)
        }
        if (entry?.controller.sync(binding, states, enabled)) shouldRequestFrame = true
      }
      for (const [key, entry] of entries)
        if (!activeKeys.has(key)) {
          disposeEntry(entry)
          entries.delete(key)
          shouldRequestFrame = true
        }
      shouldRequestFrame && requestFrame()
    },
    tick(nowMs: number) {
      if (disposed) return false
      reducedMotionQuery ||= globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null
      let animating = false
      for (const entry of entries.values())
        if (entry.controller.tick(nowMs, reducedMotionQuery?.matches === true)) animating = true
      return animating
    },
    dispose() {
      disposed = true
      for (const entry of entries.values()) disposeEntry(entry)
      entries.clear()
    },
  }
}
