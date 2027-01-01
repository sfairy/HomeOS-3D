/** Shared scene-location keys and visibility helper for runtime environment effects. */

export const sceneModelKey = (binding: any) => JSON.stringify([binding.floorId, binding.modelId])

export const isVisibleInSceneHierarchy = (sceneNode: any) => {
  for (let ancestor = sceneNode; ancestor; ancestor = ancestor.parent) if (ancestor.visible === false) return false
  return true
}
