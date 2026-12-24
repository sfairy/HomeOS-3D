/** 引导自测（原 `app-boot.ts` 引导体内的 material-test / instance-test 两段）：URL 参数驱动的模型材质与共享几何实例化自检，经 `data-material-test*` / `data-instance-test*` 暴露结果。 */

import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'

/** 自测需要的外部状态：应用上下文（渲染器三件套）+ 模型注册表与加载/挂载入口 + 合批/释放工具 + 类型目录与集合 + 主题视图设置。 */
export interface BootSelfTestDeps {
  appCtx: any
  ensureExternalModelLoaded: (modelType: string) => Promise<any>
  ensureRenderReady: () => Promise<any>
  applyItemOptimization: (node: any, item: any) => any
  externalModelRegistry: any
  disposeObjectTree: (node: any) => void
  batchSharedMeshes: (group: any, entries: any[]) => any
  itemTypeCatalog: any
  ALL_ITEM_MODELS: any
  instanceTestTypeSet: Set<string>
  defaultViewSettings: { furniture: any }
}

export function runBootSelfTests(deps: BootSelfTestDeps): void {
  const materialTestType = new URLSearchParams(window.location.search).get('material-test')
  materialTestType &&
    (async () => {
      const materialTestGroup = new THREE.Group()
      try {
        document.documentElement.dataset.materialTestStage = 'loading'
        const materialTestDefinition = (deps.itemTypeCatalog as any)[materialTestType]
        if (!materialTestDefinition || !(deps.ALL_ITEM_MODELS as any)[materialTestType])
          throw new Error('Unsupported material test type: ' + materialTestType)
        if (!(await deps.ensureExternalModelLoaded(materialTestType)))
          throw new Error('Material test model failed to load: ' + materialTestType)
        document.documentElement.dataset.materialTestStage = 'renderer'
        for (
          let materialLoadFrameIndex = 0;
          !deps.appCtx.threeRenderer && materialLoadFrameIndex < 120;
          materialLoadFrameIndex += 1
        )
          await deps.ensureRenderReady()
        if (!deps.appCtx.threeRenderer || !deps.appCtx.threeCamera || !deps.appCtx.threeScene)
          throw new Error('Material test renderer was not initialized')
        const materialTestResults: any = []
        for (let materialTestIndex = 0; materialTestIndex < 3; materialTestIndex += 1) {
          const materialTestItem = {
              id: 'material-test-' + materialTestType + '-' + (materialTestIndex + 1),
              type: materialTestType,
              width: materialTestDefinition.width,
              height: materialTestDefinition.height,
              depth: materialTestDefinition.depth,
              elevation: 0,
              rotation: 0,
            },
            materialTestNode = new THREE.Group()
          if (!deps.applyItemOptimization(materialTestNode, materialTestItem))
            throw new Error('Material test model was not mounted: ' + materialTestType)
          materialTestNode.traverse((materialTestMesh: any) => {
            if (!materialTestMesh.isMesh) return
            const meshMaterialList = Array.isArray(materialTestMesh.material)
              ? materialTestMesh.material
              : [materialTestMesh.material]
            materialTestResults.push(...meshMaterialList.filter(Boolean))
          })
          materialTestGroup.add(materialTestNode)
        }
        document.documentElement.dataset.materialTestStage = 'compiling'
        deps.appCtx.threeRenderer.compile(materialTestGroup, deps.appCtx.threeCamera, deps.appCtx.threeScene)
        const uniqueMaterialCount = new Set(materialTestResults).size
        for (let materialWaitFrameIndex = 0; materialWaitFrameIndex < 600; materialWaitFrameIndex += 1) {
          const pendingModelLoadState = deps.externalModelRegistry.modelLoadState()
          if (pendingModelLoadState.active === 0 && pendingModelLoadState.queued === 0) break
          await deps.ensureRenderReady()
        }
        const finalModelLoadState = deps.externalModelRegistry.modelLoadState(),
          materialTestStats = {
            models: 3,
            slots: materialTestResults.length,
            unique: uniqueMaterialCount,
            shared: materialTestResults.length - uniqueMaterialCount,
            cacheMaterials: finalModelLoadState.materials,
            cacheReuses: finalModelLoadState.materialReuses,
          }
        document.documentElement.dataset.materialTestStats = JSON.stringify(materialTestStats)
        const materialTestStatusElement = document.createElement('output')
        materialTestStatusElement.id = 'homeos-material-test-output'
        materialTestStatusElement.setAttribute('aria-live', 'polite')
        materialTestStatusElement.textContent =
          '材质测试 ' +
          materialTestType +
          '：' +
          materialTestStats.models +
          ' 个模型，' +
          materialTestStats.slots +
          ' 个材质槽，' +
          materialTestStats.unique +
          ' 种唯一材质，' +
          materialTestStats.shared +
          ' 个槽复用；当前缓存 ' +
          materialTestStats.cacheMaterials +
          ' 种，累计复用 ' +
          materialTestStats.cacheReuses +
          ' 次。'
        document.body.append(materialTestStatusElement)
        document.documentElement.dataset.materialTestReady = materialTestType
        document.documentElement.dataset.materialTestStage = 'ready'
      } catch (materialTestError: any) {
        document.documentElement.dataset.materialTestError = materialTestError?.message || String(materialTestError)
        document.documentElement.dataset.materialTestStage = 'error'
      } finally {
        deps.disposeObjectTree(materialTestGroup)
      }
    })()
  const instanceTestType = new URLSearchParams(window.location.search).get('instance-test')
  if (instanceTestType) {
    const instanceTestGroup = new THREE.Group(),
      instanceTestGeometry = new THREE.BoxGeometry(0.5, 0.86, 0.5)
    try {
      if (deps.instanceTestTypeSet.has(instanceTestType))
        throw new Error('Unsupported instance test type: ' + instanceTestType)
      const instanceTestEntries: any[] = []
      for (let instanceTestIndex = 0; instanceTestIndex < 3; instanceTestIndex += 1) {
        const instanceTestItem = {
            id: 'instance-test-' + instanceTestType + '-' + (instanceTestIndex + 1),
            type: instanceTestType,
          },
          instanceTestItemGroup = new THREE.Group(),
          instanceTestMesh = new THREE.Mesh(
            instanceTestGeometry,
            new THREE.MeshStandardMaterial({
              color: deps.defaultViewSettings.furniture,
              roughness: 0.72,
            }),
          )
        instanceTestMesh.position.y = 0.43
        instanceTestMesh.userData.externalModelSharedGeometry = true
        instanceTestItemGroup.position.x = instanceTestIndex * 0.9
        instanceTestItemGroup.rotation.y = THREE.MathUtils.degToRad(instanceTestIndex * 30)
        instanceTestItemGroup.add(instanceTestMesh)
        instanceTestGroup.add(instanceTestItemGroup)
        instanceTestEntries.push({
          item: instanceTestItem,
          group: instanceTestItemGroup,
        })
      }
      const instanceTestStats = deps.batchSharedMeshes(instanceTestGroup, instanceTestEntries)
      document.documentElement.dataset.instanceTestStats = JSON.stringify(instanceTestStats)
      document.documentElement.dataset.instanceTestReady = instanceTestType
    } catch (instanceTestError: any) {
      document.documentElement.dataset.instanceTestError = instanceTestError?.message || String(instanceTestError)
    } finally {
      deps.disposeObjectTree(instanceTestGroup)
      instanceTestGeometry.dispose()
    }
  }
}
