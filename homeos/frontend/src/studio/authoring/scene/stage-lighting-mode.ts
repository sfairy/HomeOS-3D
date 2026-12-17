export function isLegacyEmbedStageLighting(searchParams: URLSearchParams) {
  return searchParams.get('lighting') !== 'standard'
}

/** 判据 + 诊断上报：舞台只跑一次，落选的那条管线不会留下任何痕迹。诊断本身不能影响渲染，任何异常都吞掉。 */
export function resolveStageLightingPipeline(searchParams: URLSearchParams) {
  const lighting = searchParams.get('lighting') || '',
    lightingVersion = searchParams.get('lightingVersion') || '',
    isLegacy = isLegacyEmbedStageLighting(searchParams),
    report = {
      lighting,
      lightingVersion,
      // 版本位缺失 = 宿主产物是旧的；这里如实标出来，方便一眼看出该清缓存还是重发版。
      staleHost: lighting === 'standard' && lightingVersion !== '2',
      pipeline: isLegacy ? 'stage-region' : 'stage-standard',
    }
  try {
    document.documentElement.dataset.i3dLightingPipeline = JSON.stringify(report)
    window.HomeOSLog?.info?.('[3D 舞台] 光影管线', report)
  } catch {
    /* 诊断写入失败不影响渲染 */
  }
  return isLegacy
}
