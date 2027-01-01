/** 环境渲染 / 气流 / 描边按需加载门面：入口只保留同步代理，重模块在首个渲染周期后异步加载并回放最后状态。 */

export function createLazyEnvironmentScene(options: any) {
  let impl: any = null,
    disposed = false,
    latestRoot: any[] | null = null,
    latestMode: any = null
  let pendingCalls: [string, any[]][] = []
  void import('../../environment/environment-scene')
    .then(({ createEnvironmentScene }) => {
      if (disposed) return
      impl = createEnvironmentScene(options)
      if (latestRoot) impl.setRoot(...latestRoot)
      if (latestMode) impl.setMode(latestMode)
      for (const [methodName, methodArgs] of pendingCalls) impl[methodName]?.(...methodArgs)
      pendingCalls = []
    })
    .catch(() => {})
  return {
    setRoot(root: any, revision: any) {
      impl ? impl.setRoot(root, revision) : (latestRoot = [root, revision])
    },
    setMode(mode: any) {
      impl ? impl.setMode(mode) : (latestMode = mode)
    },
    tick(timestampMs: any) {
      return impl?.tick(timestampMs) ?? false
    },
    preparePresentationMaterials(...args: any[]) {
      if (impl) return impl.preparePresentationMaterials(...args)
      pendingCalls.push(['preparePresentationMaterials', args])
    },
    retainRoot(root: any) {
      if (impl) impl.retainRoot(root)
      else pendingCalls.push(['retainRoot', [root]])
    },
    releaseRoot(root: any, options?: any) {
      if (impl) impl.releaseRoot(root, options)
      else pendingCalls.push(['releaseRoot', [root, options]])
    },
    persistentMaterialKey(material: any) {
      return impl?.persistentMaterialKey?.(material) ?? null
    },
    get isActive() {
      return impl?.isActive ?? false
    },
    dispose() {
      disposed = true
      if (impl) {
        impl.dispose()
        impl = null
      }
      pendingCalls = []
    },
  }
}

export function createLazyScreenOutlines(options: any) {
  let impl: any = null,
    disposed = false,
    pendingSync: any[] | null = null,
    pendingAvailable: any = null,
    pendingPause = false,
    pendingUpdate = false
  void import('../../environment/environment-outlines-entry')
    .then(({ createScreenOutlinesEntry }) => {
      if (disposed) return
      impl = createScreenOutlinesEntry(options)
      if (pendingAvailable !== null) impl.setAvailable(pendingAvailable)
      if (pendingSync) impl.sync(...pendingSync)
      if (pendingPause) impl.pause()
      if (pendingUpdate) impl.update()
    })
    .catch(() => {})
  return {
    sync(...args: any[]) {
      pendingSync = args
      impl?.sync(...args)
    },
    update() {
      pendingUpdate = true
      impl?.update()
    },
    pause() {
      pendingPause = true
      impl?.pause()
    },
    setAvailable(isAvailable: any) {
      pendingAvailable = isAvailable
      impl?.setAvailable(isAvailable)
    },
    cameraChanged() {
      return impl?.cameraChanged() ?? false
    },
    nextDelay() {
      return impl?.nextDelay() ?? Infinity
    },
    dispose() {
      disposed = true
      impl?.dispose()
      impl = null
      pendingSync = null
    },
  }
}

export function createLazyRangehoodAirflow(options: any) {
  let impl: any = null,
    disposed = false,
    latestSync: any[] | null = null,
    latestAvailable: any = null
  void import('../../environment/rangehood-airflow')
    .then(({ createRangehoodAirflow }) => {
      if (disposed) return
      impl = createRangehoodAirflow(options)
      if (latestAvailable !== null) impl.setAvailable(latestAvailable)
      if (latestSync) impl.sync(...latestSync)
    })
    .catch(() => {})
  return {
    sync(...args: any[]) {
      latestSync = args
      impl?.sync(...args)
    },
    tick(nowMs: any) {
      return impl?.tick(nowMs) ?? false
    },
    nextDelay() {
      return impl?.nextDelay() ?? Infinity
    },
    setAvailable(isAvailable: any) {
      latestAvailable = isAvailable
      impl?.setAvailable(isAvailable)
    },
    dispose() {
      disposed = true
      if (impl) {
        impl.dispose()
        impl = null
      }
    },
  }
}

export function createLazyCameraViews(mountOptions: any, options: any) {
  let impl: any = null,
    disposed = false,
    latestSync: any[] | null = null
  void import('../../security/camera-view')
    .then(({ createCameraModelLookup, createCameraViews }) => {
      if (disposed) return
      impl = createCameraViews(mountOptions, {
        ...options,
        findCamera: createCameraModelLookup(),
      })
      if (latestSync) impl.sync(...latestSync)
    })
    .catch(() => {})
  return {
    sync(...args: any[]) {
      latestSync = args
      impl?.sync(...args)
    },
    tick(timestampMs: any) {
      impl?.tick(timestampMs)
    },
    nextDelay(timestampMs: any) {
      return impl?.nextDelay(timestampMs) ?? Infinity
    },
    dispose() {
      disposed = true
      if (impl) {
        impl.dispose()
        impl = null
      }
    },
  }
}

export function createLazyEnvironmentAirflow(options: any) {
  let impl: any = null,
    disposed = false,
    latestRoot: any[] | null = null,
    latestState: any = null
  void import('../../environment/environment-airflow')
    .then(({ createEnvironmentAirflow }) => {
      if (disposed) return
      impl = createEnvironmentAirflow(options)
      if (latestRoot) impl.setRoot(...latestRoot)
      if (latestState) impl.setState(latestState)
    })
    .catch(() => {})
  return {
    setRoot(root: any, revision: any) {
      impl ? impl.setRoot(root, revision) : (latestRoot = [root, revision])
    },
    setState(state: any) {
      impl ? impl.setState(state) : (latestState = state)
    },
    tick(timestampMs: any) {
      return impl?.tick(timestampMs) ?? false
    },
    nextDelay() {
      return impl?.nextDelay() ?? Infinity
    },
    dispose() {
      disposed = true
      if (impl) {
        impl.dispose()
        impl = null
      }
    },
  }
}
