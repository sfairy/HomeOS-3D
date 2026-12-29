/** 数量统计从 3D 交互（灯光 / 窗帘 / 空调）一键带入与去重（对齐上游 `light-statistics-list.js`）。 */

export const LIGHT_STATISTICS_ENTITY_LIMIT = 500

export type LightStatisticsImportKind = 'lights' | 'curtains' | 'airConditioners'

export interface LightStatistics3dSource {
  id: string
  label: string
  current: boolean
}

export interface LightStatisticsImportResult {
  added: number
  duplicate: number
  unbound: number
  unsupported: number
  overflow: boolean
}

export function lightStatisticsEntityIds(component: any): string[] {
  const ids = Array.isArray(component?.properties?.entityIds) ? component.properties.entityIds : []
  return [...new Set<string>(ids.map((id: any) => String(id || '').trim()).filter(Boolean))]
}

export function lightStatistics3dSources(projectDocument: any, activePagePath: any) {
  const pages = projectDocument?.pages || [],
    sharedOnActive = new Set(
      (pages.find((page: any) => page.path === activePagePath)?.sharedComponentIds || []) as string[],
    ),
    sources: LightStatistics3dSource[] = []
  function visit(component: any, pageLabel: string, current: boolean) {
    if (component.type === 'interaction3d') {
      const label = component.properties?.label || component.properties?.instanceName || '3D 交互'
      sources.push({ id: component.id, label: `${pageLabel} · ${label}`, current })
    }
    for (const child of component.children || []) visit(child, pageLabel, current)
  }
  for (const page of pages)
    for (const component of page.components || [])
      visit(component, page.name || page.path, page.path === activePagePath)
  for (const component of projectDocument?.sharedComponents || [])
    visit(component, '侧边栏', sharedOnActive.has(component.id))
  const current = sources.length === 1 ? sources : sources.filter((source) => source.current)
  return { sources, defaultId: current.length === 1 ? current[0]?.id || '' : '' }
}

export function appendLightStatistics3dEntities(
  statisticsComponent: any,
  interaction3dComponent: any,
  kind: LightStatisticsImportKind | string,
  formatLabel: (entityId: string, fallbackLabel?: any) => string | null | undefined,
): LightStatisticsImportResult | null {
  if (statisticsComponent?.type !== 'light-statistics' || interaction3dComponent?.type !== 'interaction3d') return null
  const properties = interaction3dComponent.properties || {},
    entries =
      kind === 'lights'
        ? properties.lights
        : kind === 'curtains'
          ? properties.environment?.curtains
          : kind === 'airConditioners'
            ? properties.environment?.airConditioners
            : null,
    existing = lightStatisticsEntityIds(statisticsComponent),
    seen = new Set(existing),
    additions: [string, string][] = [],
    summary: LightStatisticsImportResult = { added: 0, duplicate: 0, unbound: 0, unsupported: 0, overflow: false }
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (kind === 'airConditioners' && entry?.climateType === 'bath-heater') continue
    const entityId = String(entry?.entityId || '').trim()
    if (!entityId) {
      summary.unbound++
      continue
    }
    if (seen.has(entityId)) {
      summary.duplicate++
      continue
    }
    if (
      !/^[a-z_]+\.[a-z0-9_]+$/.test(entityId) ||
      (kind === 'curtains' && !entityId.startsWith('cover.')) ||
      (kind === 'airConditioners' && !entityId.startsWith('climate.'))
    ) {
      summary.unsupported++
      continue
    }
    const label = formatLabel(entityId, entry.label)
    if (!label) {
      summary.unsupported++
      continue
    }
    seen.add(entityId)
    additions.push([entityId, label])
  }
  if (!additions.length) return summary
  if (seen.size > LIGHT_STATISTICS_ENTITY_LIMIT) return { ...summary, overflow: true }
  statisticsComponent.properties = {
    ...statisticsComponent.properties,
    entityIds: [...seen],
    entityLabels: {
      ...statisticsComponent.properties?.entityLabels,
      ...Object.fromEntries(additions),
    },
  }
  return { ...summary, added: additions.length }
}
