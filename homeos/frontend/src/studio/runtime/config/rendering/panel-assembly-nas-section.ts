/** 面板总装切片：NAS 数据来源与「功能设置」指标勾选折叠面板。 */

import { nasGroups } from '../../devices/nas/nas'
import type { NasMetricEntry } from './panel-assembly-context'

export type { NasMetricEntry }

/** NAS「功能设置」分区里的指标勾选折叠面板：搜索、分组排序、全选 / 全不选。 */
export function appendNasMetricChooser(
  container: HTMLElement,
  context: {
    editorHost: any
    vector: any
    createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
    createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
    openItemPicker: (targetField: any, itemPickerTrigger: any) => Promise<void>
    refreshEditorPreview: (markChanged?: boolean) => any
    renderPanel: () => unknown
  },
): void {
  const { editorHost, vector, createConfigSection, createSettingRow, openItemPicker, refreshEditorPreview } = context
  function appendNasMetricChooserInner(container: HTMLElement) {
    const nasStatusSource = vector.statusSource as {
        groupOrder?: string[]
        visibleMetrics?: string[]
        metrics: NasMetricEntry[]
      },
      nasPreviewButton = editorHost.createButton('实时预览弹窗', async () => {
        try {
          await editorHost.editorRuntime?.focusCommand('preview-device-panel', vector.id)
        } catch (nasPreviewError) {
          editorHost.isDisposed || (editorHost.errorMessageElement.textContent = (nasPreviewError as Error)?.message)
        }
      })
    container.append(
      nasPreviewButton,
      editorHost.createElement(
        'p',
        'i3d-note',
        '勾选显示内容；在预览中拖动卡片调整组内顺序、拖动右下角调整大小。修改实时预览，保存配置后生效。',
      ),
    )
    const nasChooserDetails = editorHost.createElement('details', 'i3d-extra-chooser'),
      nasChooserSummary = editorHost.createElement('summary'),
      nasSearchInput = editorHost.createElement('input'),
      nasChooserActions = editorHost.createElement('div', 'dialog-actions'),
      nasEntityList = editorHost.createElement('div', 'i3d-extra-entity-list')
    nasSearchInput.placeholder = '搜索 NAS 指标名称或 ID'
    nasSearchInput.setAttribute('aria-label', '搜索 NAS 指标')
    const selectedMetricIds = () =>
        new Set<string>(
          nasStatusSource.visibleMetrics ||
            nasStatusSource.metrics.map((metricProbe: NasMetricEntry) => metricProbe.entityId),
        ),
      isChooserAlive = () =>
        !editorHost.isDisposed && editorHost.isAccessAllowed && vector.statusSource === nasStatusSource,
      syncChooserSummary = () =>
        (nasChooserSummary.textContent = '选择显示内容（已选 ' + selectedMetricIds().size + ' 项）'),
      toggleAllMetrics = (selectAll: boolean) => {
        isChooserAlive() &&
          ((nasStatusSource.visibleMetrics = selectAll
            ? nasStatusSource.metrics.map((metricProbe: NasMetricEntry) => metricProbe.entityId)
            : []),
          renderNasMetricList(),
          refreshEditorPreview())
      }
    nasChooserActions.append(
      editorHost.createButton('全选', () => toggleAllMetrics(true)),
      editorHost.createButton('全不选', () => toggleAllMetrics(false)),
    )
    function renderNasMetricList() {
      nasEntityList.replaceChildren()
      syncChooserSummary()
      const selectedIds = selectedMetricIds(),
        searchQuery = String(nasSearchInput.value).trim().toLowerCase(),
        orderedGroups = nasGroups(nasStatusSource).filter(([nasGroupProbe]) =>
          nasStatusSource.metrics.some((groupMetricProbe: NasMetricEntry) => groupMetricProbe.group === nasGroupProbe),
        )
      for (const [groupIndex, groupEntry] of orderedGroups.entries()) {
        const [metricGroupKey, metricGroupLabel] = groupEntry as [string, string],
          groupMetrics = nasStatusSource.metrics.filter(
            (groupMetricProbe: NasMetricEntry) =>
              groupMetricProbe.group === metricGroupKey &&
              (groupMetricProbe.label + ' ' + groupMetricProbe.entityId).toLowerCase().includes(searchQuery),
          )
        if (!groupMetrics.length) continue
        const groupSectionElement = editorHost.createElement('section'),
          groupHeadingElement = editorHost.createElement('div', 'i3d-nas-fields-heading'),
          moveMetricGroup = (groupOffset: number) => {
            if (!isChooserAlive()) return
            const groupTargetIndex = groupIndex + groupOffset
            groupTargetIndex < 0 ||
              groupTargetIndex >= orderedGroups.length ||
              (([orderedGroups[groupIndex], orderedGroups[groupTargetIndex]] = [
                orderedGroups[groupTargetIndex],
                orderedGroups[groupIndex],
              ]),
              (nasStatusSource.groupOrder = orderedGroups.map((orderedGroupProbe) => orderedGroupProbe[0])),
              renderNasMetricList(),
              refreshEditorPreview())
          },
          groupUpButton = editorHost.createButton('↑', () => moveMetricGroup(-1)),
          groupDownButton = editorHost.createButton('↓', () => moveMetricGroup(1))
        groupUpButton.disabled = groupIndex === 0
        groupDownButton.disabled = groupIndex === orderedGroups.length - 1
        groupUpButton.setAttribute('aria-label', '上移' + metricGroupLabel + '分组')
        groupDownButton.setAttribute('aria-label', '下移' + metricGroupLabel + '分组')
        groupHeadingElement.append(editorHost.createElement('h4', '', metricGroupLabel), groupUpButton, groupDownButton)
        groupSectionElement.append(groupHeadingElement)
        for (const nasMetricEntry of groupMetrics) {
          const metricRowElement = editorHost.createElement('label', 'i3d-extra-entity-row'),
            metricCheckboxElement = editorHost.createElement('input')
          metricCheckboxElement.type = 'checkbox'
          metricCheckboxElement.checked = selectedIds.has(nasMetricEntry.entityId)
          metricCheckboxElement.setAttribute('aria-label', nasMetricEntry.label)
          metricRowElement.title = nasMetricEntry.entityId
          metricCheckboxElement.addEventListener('change', () => {
            if (!isChooserAlive()) return
            const nextSelectedIds = selectedMetricIds()
            metricCheckboxElement.checked
              ? nextSelectedIds.add(nasMetricEntry.entityId)
              : nextSelectedIds.delete(nasMetricEntry.entityId),
              // 保持 metrics 原顺序，只过滤可见项。
              (nasStatusSource.visibleMetrics = nasStatusSource.metrics
                .filter((visibleMetricProbe: NasMetricEntry) => nextSelectedIds.has(visibleMetricProbe.entityId))
                .map((visibleMetricProbe: NasMetricEntry) => visibleMetricProbe.entityId)),
              syncChooserSummary(),
              refreshEditorPreview()
          })
          const metricDetailElement = editorHost.createElement('span')
          metricDetailElement.append(
            editorHost.createElement('strong', '', nasMetricEntry.label),
            editorHost.createElement('small', '', nasMetricEntry.entityId),
          )
          metricRowElement.append(metricCheckboxElement, metricDetailElement)
          groupSectionElement.append(metricRowElement)
        }
        nasEntityList.append(groupSectionElement)
      }
      nasEntityList.children.length ||
        nasEntityList.append(editorHost.createElement('p', 'i3d-note', '没有匹配的指标。'))
    }
    nasSearchInput.addEventListener('input', renderNasMetricList)
    nasChooserDetails.append(nasChooserSummary, nasSearchInput, nasChooserActions, nasEntityList)
    container.append(nasChooserDetails)
    renderNasMetricList()
  }
  const nasSourceButton = editorHost.createButton(
    vector.statusSource?.name || '选择飞牛、群晖或绿联',
    () => void openItemPicker('nas', nasSourceButton),
  )
  if (
    ((nasSourceButton.className = 'i3d-picker-button'),
    createSettingRow(container, 'NAS 数据来源', nasSourceButton),
    vector.statusSource?.metrics?.length)
  ) {
    // 指标勾选独立成「功能设置」分区（上游同口径）：它和「数据来源」是两件事。
    appendNasMetricChooserInner(createConfigSection('功能设置'))
  }
  container.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      vector.statusSource
        ? vector.statusSource.metrics.length
          ? '已匹配 ' + vector.statusSource.metrics.length + ' 项状态。点击数据来源可重新匹配；弹窗只展示状态。'
          : '已关联 NAS，暂未找到启用的状态指标。请在 Home Assistant 启用指标并同步目录，再点击数据来源重新匹配。'
        : '选择整台 NAS，自动匹配 CPU、内存、温度、存储和网络。无需逐个选择传感器。',
    ),
  )
  if (vector.entityId && !vector.statusSource) {
    container.append(
      editorHost.createElement(
        'p',
        'i3d-note',
        '旧版绑定仅按 on/off 控制指示灯，不会开关 NAS 或关联整台设备。安全状态表示告警，不应作为开机依据；选择 NAS 数据来源后将替换旧绑定。',
      ),
    )
  }
}
