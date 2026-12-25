import { requestInteraction3dAccess } from './bridge'

/** 组件树里全部 interaction3d 条目：按「路径」归档，供前后快照对比。 */
function interaction3dEntries(componentTree: any, pathSegments: any[] = [], entriesByPath = new Map()) {
  if (Array.isArray(componentTree))
    componentTree.forEach((arrayItem, arrayIndex) =>
      interaction3dEntries(
        arrayItem,
        [...pathSegments, String(arrayItem?.id ?? arrayItem?.path ?? arrayIndex)],
        entriesByPath,
      ),
    )
  else {
    if (componentTree && typeof componentTree == 'object') {
      if (componentTree.type === 'interaction3d')
        return (entriesByPath.set(JSON.stringify(pathSegments), componentTree), entriesByPath)
      for (const [propertyKey, propertyValue] of Object.entries(componentTree))
        interaction3dEntries(propertyValue, [...pathSegments, propertyKey], entriesByPath)
    }
  }
  return entriesByPath
}
function isDeepEqual(leftValue: any, rightValue: any): any {
  if (leftValue === rightValue) return true
  if (
    !leftValue ||
    !rightValue ||
    typeof leftValue != 'object' ||
    typeof rightValue != 'object' ||
    Array.isArray(leftValue) !== Array.isArray(rightValue)
  )
    return false
  const leftKeys = Object.keys(leftValue)
  return leftKeys.length !== Object.keys(rightValue).length
    ? false
    : leftKeys.every(
        (objectKey) => Object.hasOwn(rightValue, objectKey) && isDeepEqual(leftValue[objectKey], rightValue[objectKey]),
      )
}
function stripPositionZIndex(component: any) {
  if (!component) return null
  const { zIndex: strippedZIndex, ...remainingPosition } = component.position || {}
  return {
    ...component,
    position: remainingPosition,
  }
}
function changesInteraction3d(previousProject: any, nextProject: any) {
  const previousEntriesByPath = interaction3dEntries(previousProject),
    nextEntriesByPath = interaction3dEntries(nextProject)
  for (const [entryPath, nextEntry] of nextEntriesByPath)
    if (!isDeepEqual(stripPositionZIndex(nextEntry), stripPositionZIndex(previousEntriesByPath.get(entryPath))))
      return true
  const nextSharedComponentIdSet = new Set(
    (nextProject?.sharedComponents || [])
      .filter((sharedComponentCandidate: any) => interaction3dEntries(sharedComponentCandidate).size)
      .map((sharedComponentEntry: any) => sharedComponentEntry.id),
  )
  return (nextProject?.pages || []).some((nextPage: any) => {
    const previousSharedComponentIdSet = new Set(
      (previousProject?.pages || []).find((previousPage: any) => previousPage.id === nextPage.id)?.sharedComponentIds ||
        [],
    )
    return (nextPage.sharedComponentIds || []).some(
      (sharedComponentId: any) =>
        nextSharedComponentIdSet.has(sharedComponentId) && !previousSharedComponentIdSet.has(sharedComponentId),
    )
  })
}
export async function guardInteraction3dChanges(currentProject: any, incomingProject: any) {
  changesInteraction3d(currentProject, incomingProject) && (await requestInteraction3dAccess())
}
