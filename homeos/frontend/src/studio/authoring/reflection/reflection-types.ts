export type ReflectionTargetSize = { width: number; height: number }

export type SizedTarget = { width: number; height: number; setSize: (width: number, height: number) => void }

export type Vector2Like = { x: number; y: number; set: (x: number, y: number) => Vector2Like }

export type TargetRenderer = {
  capabilities?: { maxTextureSize?: number }
  getDrawingBufferSize?: (target: Vector2Like) => Vector2Like
}

export type OverlayUniforms = {
  reflection: { value: { image?: { width?: number; height?: number } } | null }
  texelSize: { value: Vector2Like }
  smoothTaps: { value: number }
}
