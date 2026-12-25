import type { ReflectionTargetSize } from './reflection-types'

/**
 * 步长写在 UV 空间，实际模糊半径 = step × 贴图边长，因此「固定 /512」等价于
 * 「视觉模糊半径与捕获分辨率无关」（256/512/768 档看到的是同一档模糊）。
 * 非正方形贴图按短边换算两个方向的步长，保持横纵半径一致。
 */
export const BLUR_REFERENCE_RESOLUTION = 512,
  BLUR_TEXEL_RADIUS = 2

const QUAD_VERTEX_SHADER = 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}'
const BLUR_FRAGMENT_SHADER = `uniform sampler2D source; uniform vec2 step; varying vec2 vUv;
void main(){ gl_FragColor=texture2D(source,vUv)*.227027;
gl_FragColor+=(texture2D(source,vUv+step*1.384615)+texture2D(source,vUv-step*1.384615))*.316216;
gl_FragColor+=(texture2D(source,vUv+step*3.230769)+texture2D(source,vUv-step*3.230769))*.070270; }`

type ResolveTarget = {
  width: number
  height: number
  texture: unknown
  depthBuffer?: boolean
  samples?: number
  scissorTest?: boolean
  scissor?: { set: (...values: number[]) => unknown }
  setSize: (width: number, height: number) => void
  dispose: () => void
}

type QuadMaterial = {
  uniforms: { source: { value: unknown }; step?: { value: { set: (x: number, y: number) => unknown } } }
  dispose: () => void
}

type ResolveNamespace = {
  Scene: new () => { add: (object: unknown) => unknown }
  OrthographicCamera: new (...bounds: number[]) => unknown
  ShaderMaterial: new (parameters: Record<string, unknown>) => QuadMaterial
  Vector2: new () => unknown
  Mesh: new (geometry: unknown, material: unknown) => { geometry: { dispose: () => void }; material: unknown }
  PlaneGeometry: new (width: number, height: number) => unknown
}

type ResolveRenderer = {
  setRenderTarget: (target: unknown) => void
  clear: () => void
  render: (scene: unknown, camera: unknown) => void
}

/**
 * 双向高斯模糊 pass（与上游 0.9.8 捕获后处理一致）：先横后纵，支持共享捕获的窗口
 * scissor 与「共享非 native 时依赖 renderer.autoClear」的跳过清屏条件。
 */
export function createReflectionBlur(three: ResolveNamespace, renderer: ResolveRenderer) {
  const scene = new three.Scene(),
    camera = new three.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    blurMaterial = new three.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { source: { value: null }, step: { value: new three.Vector2() } },
      vertexShader: QUAD_VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT_SHADER,
    }),
    mesh = new three.Mesh(new three.PlaneGeometry(2, 2), blurMaterial)
  scene.add(mesh)
  return {
    pass(
      source: ResolveTarget,
      destination: ResolveTarget,
      size: ReflectionTargetSize,
      horizontal: boolean,
      cropPixels: number[] | null,
      clearBefore: boolean,
    ) {
      const shortSide = Math.min(size.width, size.height),
        baseStep = BLUR_TEXEL_RADIUS / BLUR_REFERENCE_RESOLUTION
      blurMaterial.uniforms.source.value = source.texture
      blurMaterial.uniforms.step?.value.set(
        horizontal ? baseStep * (shortSide / size.width) : 0,
        horizontal ? 0 : baseStep * (shortSide / size.height),
      )
      cropPixels && (destination.scissor?.set(...cropPixels), (destination.scissorTest = true))
      try {
        renderer.setRenderTarget(destination)
        clearBefore && renderer.clear()
        renderer.render(scene, camera)
      } finally {
        cropPixels &&
          ((destination.scissorTest = false), destination.scissor?.set(0, 0, destination.width, destination.height))
      }
    },
    dispose() {
      mesh.geometry.dispose()
      blurMaterial.dispose()
    },
  }
}
