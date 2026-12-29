/** 独立动作（脚本）契约：`tap` / `doubleTap` / `hold` 手势映射到 `script.*` 实体。 */

export const SCRIPT_GESTURES = Object.freeze({
  tap: '点按',
  doubleTap: '双击',
  hold: '长按',
})

export type ScriptGesture = keyof typeof SCRIPT_GESTURES

export interface ScriptTarget {
  entityId: string
}

export interface ScriptActionOwner {
  type?: string
  scriptActions?: Partial<Record<ScriptGesture, ScriptTarget>>
  independentActions?: Partial<Record<ScriptGesture, any>>
  [key: string]: unknown
}

export function isScriptTarget(entityId: unknown): entityId is string {
  return typeof entityId === 'string' && entityId.length <= 255 && /^script\.[a-z0-9_]+$/.test(entityId)
}

export function supportsScriptActions(owner: ScriptActionOwner | null | undefined): boolean {
  return !!(owner?.type && !['group', 'interaction3d'].includes(owner.type))
}

export function scriptTarget(owner: ScriptActionOwner | null | undefined, trigger: string): string {
  const entityId = (owner?.scriptActions as Record<string, ScriptTarget | undefined> | undefined)?.[trigger]?.entityId
  return supportsScriptActions(owner) && Object.hasOwn(SCRIPT_GESTURES, trigger) && isScriptTarget(entityId)
    ? entityId
    : ''
}

export function setScriptTarget(owner: ScriptActionOwner, trigger: string, entityId: string): void {
  if (
    !supportsScriptActions(owner) ||
    !Object.hasOwn(SCRIPT_GESTURES, trigger) ||
    (entityId !== '' && !isScriptTarget(entityId))
  ) {
    throw new Error('请选择有效的脚本实体。')
  }
  const scriptActions: Record<string, ScriptTarget> = { ...(owner.scriptActions as any) }
  if (entityId) scriptActions[trigger] = { entityId }
  else delete scriptActions[trigger]
  if (Object.keys(scriptActions).length) owner.scriptActions = scriptActions as any
  else delete owner.scriptActions
}
