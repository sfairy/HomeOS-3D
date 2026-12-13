/**
 * 素材选择器：实体候选、图标/图片菜单定位、大图预览、自然尺寸测量与文件夹选项。
 */
import { EditorContext } from '../canvas/editor-context'
import { TOGGLE_ENTITY_DOMAINS } from '../../shared/action-rules'
import { clampNumber } from '../editor'
import { findComponent } from '../component-tree'
import { positionFloatingMenu } from '../../shared/util/editor-floating-layout'
import { updateRelatedPopup } from '../popups/related-entities'

export interface AssetPickerDeps {
  editorCtx: EditorContext
  airConditionerEntityButtonElement: any
  airConditionerEntityMenuElement: any
  airConditionerEntityOptionsElement: any
  airConditionerEntitySearchElement: any
  allAssets: (...args: any[]) => any
  applyAssetNaturalSize: (...args: any[]) => any
  assetMatchesId: (...args: any[]) => any
  cameraEntityButtonElement: any
  cameraEntityMenuElement: any
  cameraEntityOptionsElement: any
  cameraEntitySearchElement: any
  customSelectsBySelectElement: any
  handleOperationError: any
  ibeAssetFolderElement: any
  ibeAssetMenuElement: any
  ibeAssetUploadHintElement: any
  ibeEntityButtonElement: any
  ibeEntityMenuElement: any
  ibeEntityOptionsElement: any
  ibeEntitySearchElement: any
  iconButtonEntityButtonElement: any
  iconButtonEntityMenuElement: any
  iconButtonEntityOptionsElement: any
  iconButtonEntitySearchElement: any
  imageAssetButtonElement: any
  imageAssetFolderSelectElement: any
  imageAssetLargePreviewImageElement: any
  imageAssetLargePreviewImageElementElement: any
  imageAssetLargePreviewNameElement: any
  imageAssetMenuElement: any
  imageAssetOptionsElement: any
  imageAssetUploadHintElement: any
  imageEntityButtonElement: any
  imageEntityMenuElement: any
  imageEntityOptionsElement: any
  imageEntitySearchElement: any
  lightStatisticsActionEntityButtonElement: any
  lightStatisticsActionEntityMenuElement: any
  lightStatisticsActionEntityOptionsElement: any
  lightStatisticsActionEntitySearchElement: any
  lightStatisticsEntityButtonElement: any
  lightStatisticsEntityMenuElement: any
  lightStatisticsEntityOptionsElement: any
  lightStatisticsIconButtonElement: any
  lightStatisticsIconMenuElement: any
  lightStatisticsIconOptionsElement: any
  lineChartEntityButtonElement: any
  lineChartEntityMenuElement: any
  lineChartEntityOptionsElement: any
  lineChartEntitySearchInputElement: any
  loadNavigationIconOptions: any
  measureAssetImageSize: (...args: any[]) => any
  mutateDocument: any
  navigationEntityButtonElement: any
  navigationEntityMenuElement: any
  navigationEntityOptionsElement: any
  navigationEntitySearchElement: any
  pendingAssetProbeKeysSet: any
  positionAssetLargePreview: (...args: any[]) => any
  removedComponent: any
  renderNavigationIconPreview: any
  resolveAssetPreviewUrl: (...args: any[]) => any
  resolveEffectAssetUrl: (...args: any[]) => any
  registerOverflowScrollPreviewRow: any
  resolveEntityPickerConfig: any
  resolveAssetFileUrl: any
  renderRelatedPopupEntityOptions: any
  formatEntitySummary: any
  resolveEntityCatalog: any
  describeEntityDomain: any
  formatEntityLabel: any
  closeCustomSelect: any
  syncAssetFolderOptions: (...args: any[]) => any
  titleButtonEntityButtonElement: any
  titleButtonEntityMenuElement: any
  titleButtonEntityOptionsElement: any
  titleButtonEntitySearchElement: any
  vacuumMapEntityButtonElement: any
  vacuumMapEntityMenuElement: any
  vacuumMapEntityOptionsElement: any
  vacuumMapEntitySearchElement: any
  weatherEntityButtonElement: any
  weatherEntityMenuElement: any
  weatherEntityOptionsElement: any
  weatherEntitySearchElement: any
}

export function positionLightStatisticsIconMenu(deps: AssetPickerDeps) {
  if (deps.lightStatisticsIconMenuElement.hidden) return
  positionFloatingMenu({
    anchor: deps.lightStatisticsIconButtonElement.parentElement || deps.lightStatisticsIconButtonElement,
    panel: deps.lightStatisticsIconMenuElement,
    optionsElement: deps.lightStatisticsIconOptionsElement,
    optionsReserve: 57,
    optionsMinHeight: 90,
    maxHeight: 390,
    gap: 5,
  })
}

export function positionLightStatisticsEntityMenu(deps: AssetPickerDeps) {
  if (deps.lightStatisticsEntityMenuElement.hidden) return
  positionFloatingMenu({
    anchor: deps.lightStatisticsEntityButtonElement,
    panel: deps.lightStatisticsEntityMenuElement,
    optionsElement: deps.lightStatisticsEntityOptionsElement,
    optionsReserve: 58,
    optionsMinHeight: 90,
    maxHeight: 430,
    maxWidth: Math.min(deps.lightStatisticsEntityButtonElement.getBoundingClientRect().width, window.innerWidth - 16),
    gap: 5,
  })
}

export function resolveEntityPickerConfig(deps: AssetPickerDeps, componentType = 'image') {
  return componentType === 'light-statistics'
    ? {
        componentType: componentType,
        button: deps.lightStatisticsActionEntityButtonElement,
        menu: deps.lightStatisticsActionEntityMenuElement,
        search: deps.lightStatisticsActionEntitySearchElement,
        options: deps.lightStatisticsActionEntityOptionsElement,
        except: 'light-statistics-action-entity',
        relatedSettings: false,
        recommended: (relatedPopupElementRef: any) =>
          TOGGLE_ENTITY_DOMAINS.has(deps.renderNavigationIconPreview(relatedPopupElementRef)) ? 2 : 0,
      }
    : ['navigation-button', 'scene-mode'].includes(componentType)
      ? {
          componentType: componentType,
          button: deps.navigationEntityButtonElement,
          menu: deps.navigationEntityMenuElement,
          search: deps.navigationEntitySearchElement,
          options: deps.navigationEntityOptionsElement,
          except: 'navigation-entity',
          relatedSettings: componentType !== 'scene-mode',
          recommended: (relatedPopupElementEntry: any) =>
            relatedPopupElementEntry?.virtual
              ? 3
              : TOGGLE_ENTITY_DOMAINS.has(deps.renderNavigationIconPreview(relatedPopupElementEntry))
                ? 2
                : 0,
        }
      : componentType === 'title-button'
        ? {
            componentType: componentType,
            button: deps.titleButtonEntityButtonElement,
            menu: deps.titleButtonEntityMenuElement,
            search: deps.titleButtonEntitySearchElement,
            options: deps.titleButtonEntityOptionsElement,
            except: 'title-button-entity',
            recommended: (relatedPopupElementRecord: any) =>
              relatedPopupElementRecord?.virtual
                ? 3
                : TOGGLE_ENTITY_DOMAINS.has(deps.renderNavigationIconPreview(relatedPopupElementRecord))
                  ? 2
                  : 0,
          }
        : componentType === 'vacuum-map'
          ? {
              componentType: componentType,
              button: deps.vacuumMapEntityButtonElement,
              menu: deps.vacuumMapEntityMenuElement,
              search: deps.vacuumMapEntitySearchElement,
              options: deps.vacuumMapEntityOptionsElement,
              except: 'vacuum-map-entity',
              recommended: (relatedPopupElementName: any) =>
                ['camera', 'image'].includes(deps.renderNavigationIconPreview(relatedPopupElementName))
                  ? /(?:^|[_.\s-])map(?:$|[_.\s-])|地图/i.test(
                      (relatedPopupElementName.entityId || '') + ' ' + (relatedPopupElementName.name || ''),
                    )
                    ? 2
                    : 1
                  : 0,
            }
          : componentType === 'camera'
            ? {
                componentType: componentType,
                button: deps.cameraEntityButtonElement,
                menu: deps.cameraEntityMenuElement,
                search: deps.cameraEntitySearchElement,
                options: deps.cameraEntityOptionsElement,
                except: 'camera-entity',
                recommended: (relatedPopupElementKey: any) =>
                  deps.renderNavigationIconPreview(relatedPopupElementKey) === 'camera',
              }
            : componentType === 'air-conditioner'
              ? {
                  componentType: componentType,
                  button: deps.airConditionerEntityButtonElement,
                  menu: deps.airConditionerEntityMenuElement,
                  search: deps.airConditionerEntitySearchElement,
                  options: deps.airConditionerEntityOptionsElement,
                  except: 'air-conditioner-entity',
                  recommended: (relatedPopupElementPath: any) =>
                    deps.renderNavigationIconPreview(relatedPopupElementPath) === 'climate'
                      ? 2
                      : deps.renderNavigationIconPreview(relatedPopupElementPath) === 'fan'
                        ? 1
                        : 0,
                }
              : componentType === 'device-button'
                ? {
                    componentType: componentType,
                    button: deps.iconButtonEntityButtonElement,
                    menu: deps.iconButtonEntityMenuElement,
                    search: deps.iconButtonEntitySearchElement,
                    options: deps.iconButtonEntityOptionsElement,
                    except: 'icon-button-entity',
                    recommended: (relatedPopupElementText: any) =>
                      TOGGLE_ENTITY_DOMAINS.has(deps.renderNavigationIconPreview(relatedPopupElementText)),
                  }
                : componentType === 'presence-sensor'
                  ? {
                      componentType: componentType,
                      button: deps.iconButtonEntityButtonElement,
                      menu: deps.iconButtonEntityMenuElement,
                      search: deps.iconButtonEntitySearchElement,
                      options: deps.iconButtonEntityOptionsElement,
                      except: 'icon-button-entity',
                      recommended: (relatedPopupElementCount: any) => {
                        const relatedPopupElementIndex =
                            (relatedPopupElementCount.entityId || '') +
                            ' ' +
                            (relatedPopupElementCount.name || '') +
                            ' ' +
                            (relatedPopupElementCount.originalName || '') +
                            ' ' +
                            (relatedPopupElementCount.translationKey || ''),
                          relatedPopupElementTotal = deps.removedComponent()?.properties?.sensorKind || 'presence',
                          navigationIconPreview = deps.renderNavigationIconPreview(relatedPopupElementCount)
                        return navigationIconPreview === 'event'
                          ? relatedPopupElementTotal === 'presence' &&
                            /motion|occupancy|presence|pir|moving|移动|运动|人体|有人/i.test(relatedPopupElementIndex)
                            ? 4
                            : 0
                          : navigationIconPreview !== 'binary_sensor'
                            ? 0
                            : relatedPopupElementTotal === 'water-leak'
                              ? /moisture|water|leak|flood|wet|水浸|漏水|积水|湿/i.test(relatedPopupElementIndex)
                                ? 3
                                : 1
                              : relatedPopupElementTotal === 'smoke'
                                ? /smoke|fire|烟雾|烟感|火警/i.test(relatedPopupElementIndex)
                                  ? 3
                                  : 1
                                : relatedPopupElementTotal === 'natural-gas'
                                  ? /natural[_ -]?gas|combustible|gas|燃气|天然气|可燃气/i.test(
                                      relatedPopupElementIndex,
                                    )
                                    ? 3
                                    : 1
                                  : relatedPopupElementTotal === 'door-window'
                                    ? /door|window|contact|opening|门|窗|接触/i.test(relatedPopupElementIndex)
                                      ? 3
                                      : 1
                                    : /presence|occupancy|人在|有人|存在|人体/i.test(relatedPopupElementIndex)
                                      ? 3
                                      : /motion|移动|运动/i.test(relatedPopupElementIndex)
                                        ? 1
                                        : 2
                      },
                    }
                  : componentType === 'icon-button'
                    ? {
                        componentType: componentType,
                        button: deps.iconButtonEntityButtonElement,
                        menu: deps.iconButtonEntityMenuElement,
                        search: deps.iconButtonEntitySearchElement,
                        options: deps.iconButtonEntityOptionsElement,
                        except: 'icon-button-entity',
                        recommended: (relatedPopupElementFlag: any) =>
                          deps.renderNavigationIconPreview(relatedPopupElementFlag) === 'light',
                      }
                    : componentType === 'icon-button-effect'
                      ? {
                          componentType: componentType,
                          button: deps.ibeEntityButtonElement,
                          menu: deps.ibeEntityMenuElement,
                          search: deps.ibeEntitySearchElement,
                          options: deps.ibeEntityOptionsElement,
                          except: 'ibe-entity',
                          recommended: (relatedPopupElementSlot: any) =>
                            deps.renderNavigationIconPreview(relatedPopupElementSlot) === 'light',
                        }
                      : componentType === 'weather'
                        ? {
                            componentType: componentType,
                            button: deps.weatherEntityButtonElement,
                            menu: deps.weatherEntityMenuElement,
                            search: deps.weatherEntitySearchElement,
                            options: deps.weatherEntityOptionsElement,
                            except: 'weather-entity',
                            recommended: (relatedPopupElementCase: any) =>
                              deps.renderNavigationIconPreview(relatedPopupElementCase) === 'weather',
                          }
                        : componentType === 'line-chart'
                          ? {
                              componentType: componentType,
                              button: deps.lineChartEntityButtonElement,
                              menu: deps.lineChartEntityMenuElement,
                              search: deps.lineChartEntitySearchInputElement,
                              options: deps.lineChartEntityOptionsElement,
                              except: 'line-chart-entity',
                              recommended: (relatedPopupElementStep: any) =>
                                deps.renderNavigationIconPreview(relatedPopupElementStep) === 'sensor',
                            }
                          : {
                              componentType: 'image',
                              button: deps.imageEntityButtonElement,
                              menu: deps.imageEntityMenuElement,
                              search: deps.imageEntitySearchElement,
                              options: deps.imageEntityOptionsElement,
                              except: 'entity',
                              recommended: (relatedPopupElementPhase: any) =>
                                ['image', 'camera'].includes(
                                  deps.renderNavigationIconPreview(relatedPopupElementPhase),
                                ),
                            }
}

export function renderRelatedPopupEntityOptions(deps: AssetPickerDeps, description = '', componentType = 'image') {
  const extraAltResult = deps.resolveEntityPickerConfig(componentType),
    relatedPopupElementView = deps.removedComponent()?.bindings?.entity?.entityId || '',
    relatedPopupElementStore = description.trim().toLocaleLowerCase('zh-CN'),
    relatedPopupElementCache = deps
      .resolveEntityCatalog(componentType)
      .map((mappedItemsFlag: any, mappedItemsSlot: any) => ({
        entity: mappedItemsFlag,
        index: mappedItemsSlot,
      }))
      .filter(
        ({ entity: relatedPopupElementQueue }: any) =>
          !relatedPopupElementStore ||
          (
            deps.formatEntitySummary(relatedPopupElementQueue) +
            ' ' +
            deps.renderNavigationIconPreview(relatedPopupElementQueue)
          )
            .toLocaleLowerCase('zh-CN')
            .includes(relatedPopupElementStore),
      )
      .sort((relatedPopupElementBuffer: any, relatedPopupElementCursor: any) => {
        const relatedPopupElementHandler = (relatedPopupElementPointer: any) =>
          relatedPopupElementPointer?.virtual ? 100 : Number(extraAltResult.recommended(relatedPopupElementPointer))
        return (
          relatedPopupElementHandler(relatedPopupElementCursor.entity) -
            relatedPopupElementHandler(relatedPopupElementBuffer.entity) ||
          relatedPopupElementBuffer.index - relatedPopupElementCursor.index
        )
      })
      .map(({ entity: mappedItemsCase }: any) => mappedItemsCase),
    relatedPopupElementElement = document.createElement('button')
  ;(relatedPopupElementElement.type = 'button'),
    (relatedPopupElementElement.className =
      'inspector-entity-option inspector-entity-clear' + (relatedPopupElementView ? '' : ' selected')),
    (relatedPopupElementElement.dataset.entityId = ''),
    relatedPopupElementElement.setAttribute('role', 'option'),
    relatedPopupElementElement.setAttribute('aria-selected', String(!relatedPopupElementView)),
    (relatedPopupElementElement.textContent = '不使用实体')
  const mappedItemsStep = relatedPopupElementCache.map((mappedItemsPhase: any) => {
      const relatedPopupElementPanel = document.createElement('button')
      ;(relatedPopupElementPanel.type = 'button'),
        (relatedPopupElementPanel.className =
          'inspector-entity-option' + (mappedItemsPhase.entityId === relatedPopupElementView ? ' selected' : '')),
        (relatedPopupElementPanel.dataset.entityId = mappedItemsPhase.entityId),
        relatedPopupElementPanel.setAttribute('role', 'option'),
        relatedPopupElementPanel.setAttribute(
          'aria-selected',
          String(mappedItemsPhase.entityId === relatedPopupElementView),
        )
      const relatedPopupElementSection = document.createElement('span')
      ;(relatedPopupElementSection.className = 'inspector-entity-option-content'),
        (relatedPopupElementSection.title = deps.formatEntitySummary(mappedItemsPhase))
      const relatedPopupElementCard = document.createElement('span')
      relatedPopupElementCard.className = 'inspector-entity-option-line inspector-entity-name-line'
      const relatedPopupElementBar = document.createElement('span')
      ;(relatedPopupElementBar.className = 'inspector-entity-kind'),
        (relatedPopupElementBar.textContent = '[' + deps.describeEntityDomain(mappedItemsPhase) + '] ')
      const relatedPopupElementList = document.createElement('span')
      ;(relatedPopupElementList.className = 'inspector-entity-name'),
        (relatedPopupElementList.textContent = deps.formatEntityLabel(mappedItemsPhase)),
        relatedPopupElementCard.append(relatedPopupElementBar, relatedPopupElementList)
      const relatedPopupElementRow = document.createElement('span')
      return (
        (relatedPopupElementRow.className = 'inspector-entity-option-line inspector-entity-id'),
        (relatedPopupElementRow.textContent = mappedItemsPhase.entityId),
        (relatedPopupElementRow.title = mappedItemsPhase.entityId),
        relatedPopupElementSection.append(relatedPopupElementCard, relatedPopupElementRow),
        deps.registerOverflowScrollPreviewRow(relatedPopupElementPanel, relatedPopupElementCard),
        relatedPopupElementPanel.append(relatedPopupElementSection),
        relatedPopupElementPanel
      )
    }),
    relatedPopupElementBox = document.createElement('div')
  ;(relatedPopupElementBox.className = 'inspector-picker-empty'),
    relatedPopupElementCache.length || (relatedPopupElementBox.textContent = '没有匹配的实体'),
    extraAltResult.options.replaceChildren(
      relatedPopupElementElement,
      ...mappedItemsStep,
      ...(relatedPopupElementBox.textContent ? [relatedPopupElementBox] : []),
    ),
    (extraAltResult.options.scrollTop = 0)
}

/**
 * 实体绑定按钮的展示名：只要名字，**不要实体 ID**。
 *
 * `formatEntityLabel` 已经按「设备名 → 实体名」解析，但它的最后一级
 * 仍是实体 ID；这里把它判掉，让调用方统一退到「已绑定实体」这类占位文案。
 */
function pickerEntityDisplayText(deps: AssetPickerDeps, entity: any): string {
  const displayedName = String(deps.formatEntityLabel(entity) || '').trim()
  const entityId = String(entity?.entityId || '')
  return displayedName && displayedName !== entityId ? displayedName : ''
}

export function syncPopupEntityPickerButton(deps: AssetPickerDeps, triggerElement: any) {
  const extraAltResult = deps.resolveEntityPickerConfig(triggerElement.type),
    relatedPopupElementTarget = triggerElement.bindings?.entity?.entityId || '',
    relatedPopupElementSource = deps
      .resolveEntityCatalog(triggerElement.type)
      .find((relatedPopupElementOrigin: any) => relatedPopupElementOrigin.entityId === relatedPopupElementTarget),
    // 按钮文案只要「[域] 名称」：`light.ke_ting_2` 这类实体 ID 对用户没有语义。
    // 完整摘要（名称 · ID）退到 `title`，悬停排障时仍拿得到。
    relatedPopupElementName = relatedPopupElementSource ? pickerEntityDisplayText(deps, relatedPopupElementSource) : '',
    relatedPopupElementLabel = relatedPopupElementName
      ? '[' + deps.describeEntityDomain(relatedPopupElementSource) + '] ' + relatedPopupElementName
      : relatedPopupElementTarget
        ? '已绑定实体'
        : '不使用实体',
    relatedPopupElementDetail = relatedPopupElementSource
      ? deps.formatEntitySummary(relatedPopupElementSource)
      : relatedPopupElementTarget
  let relatedPopupElementDraft = extraAltResult.button.querySelector('.inspector-picker-value')
  relatedPopupElementDraft ||
    ((relatedPopupElementDraft = document.createElement('span')),
    (relatedPopupElementDraft.className = 'inspector-picker-value'),
    extraAltResult.button.replaceChildren(relatedPopupElementDraft),
    deps.registerOverflowScrollPreviewRow(extraAltResult.button, relatedPopupElementDraft)),
    (relatedPopupElementDraft.textContent = relatedPopupElementLabel),
    (relatedPopupElementDraft.title = relatedPopupElementDetail || relatedPopupElementLabel),
    (extraAltResult.button.dataset.entityId = relatedPopupElementTarget),
    extraAltResult.button._entityCopySync?.(),
    (extraAltResult.search.value = ''),
    extraAltResult.menu.hidden || deps.renderRelatedPopupEntityOptions('', triggerElement.type),
    updateRelatedPopup(
      triggerElement,
      extraAltResult.relatedSettings === false ? null : extraAltResult.button.closest('.inspector-picker'),
    )
}

export function resolveAssetPreviewUrl(deps: AssetPickerDeps, asset = 'image') {
  const extraAltResult = deps.resolveEntityPickerConfig(asset)
  if (extraAltResult.menu.hidden) return
  const assetIdText = extraAltResult.button.getBoundingClientRect(),
    userAssetId = 5,
    assetMenuHorizontalMarginPx = 8,
    availableSizeName = Math.min(assetIdText.width, window.innerWidth - assetMenuHorizontalMarginPx * 2),
    availableSizeKey = window.innerHeight - assetIdText.bottom - userAssetId - assetMenuHorizontalMarginPx,
    measuredBoundsName = assetIdText.top - userAssetId - assetMenuHorizontalMarginPx,
    assetRelativePathState = availableSizeKey >= 250 || availableSizeKey >= measuredBoundsName,
    assetRelativePath = Math.max(150, Math.min(430, assetRelativePathState ? availableSizeKey : measuredBoundsName)),
    anchorLeftPx = assetIdText.left
  ;(extraAltResult.menu.style.left =
    clampNumber(
      anchorLeftPx,
      assetMenuHorizontalMarginPx,
      Math.max(assetMenuHorizontalMarginPx, window.innerWidth - availableSizeName - assetMenuHorizontalMarginPx),
    ) + 'px'),
    (extraAltResult.menu.style.width = availableSizeName + 'px'),
    (extraAltResult.menu.style.maxHeight = assetRelativePath + 'px'),
    (extraAltResult.options.style.maxHeight = Math.max(90, assetRelativePath - 58) + 'px'),
    (extraAltResult.menu.style.top = assetRelativePathState
      ? assetIdText.bottom + userAssetId + 'px'
      : Math.max(assetMenuHorizontalMarginPx, assetIdText.top - assetRelativePath - userAssetId) + 'px')
}

export function refreshImageAssetPickerPreview(deps: AssetPickerDeps) {
  deps.resolveAssetPreviewUrl('image')
}

export function resolveAssetFileUrl(_deps: AssetPickerDeps, asset: any) {
  if (asset?.url) return String(asset.url)
  const encodedAssetPath = String(asset?.assetId || '')
  if (encodedAssetPath.startsWith('user:')) {
    const userAssetKey = encodedAssetPath.slice(5)
    return /^[0-9a-f]{32}$/.test(userAssetKey) ? '/api/v1/assets/user/' + userAssetKey : ''
  }
  const strippedPath = String(asset?.relativePath || encodedAssetPath).replace(/^builtin:/, ''),
    join = (
      strippedPath.startsWith('v1/2D/') || strippedPath.startsWith('v1/3D/')
        ? strippedPath.replace(/^v1\//, 'v1/户型图示例/')
        : strippedPath
    )
      .split('/')
      .filter(Boolean)
      .map((pathSegment) => encodeURIComponent(pathSegment))
      .join('/')
  if (!join) return ''
  return '/assets/builtin/' + join
}

export function resolveEffectAssetUrl(deps: AssetPickerDeps, effectAsset: any) {
  const effectVariantUrl = effectAsset?.effectVariant?.url
  return typeof effectVariantUrl == 'string' && effectVariantUrl.startsWith('/api/v1/assets/effect-variant?')
    ? effectVariantUrl
    : deps.resolveAssetFileUrl(effectAsset)
}

export function assetMatchesId(_deps: AssetPickerDeps, assetRecord: any, targetAssetId: any) {
  return assetRecord?.assetId === targetAssetId
}

export function allAssets(deps: AssetPickerDeps) {
  return [...deps.editorCtx.userAssetsState, ...deps.editorCtx.userAssets]
}

export function findAssetById(deps: AssetPickerDeps, wantedAssetId: any) {
  return deps.allAssets().find((assetCandidate: any) => deps.assetMatchesId(assetCandidate, wantedAssetId))
}

export function assetDisplayName(_deps: AssetPickerDeps, namedAsset: any) {
  return String(namedAsset?.name || namedAsset?.relativePath || namedAsset?.assetId || '').replace(
    /\.(?:png|jpe?g|webp|gif|svg)$/i,
    '',
  )
}

export function exportedAssetsInFolder(deps: AssetPickerDeps, targetFolderName: any) {
  return deps.editorCtx.userAssets.filter(
    (folderAsset: any) => folderAsset.folder === targetFolderName && folderAsset.source === 'studio3d-export',
  )
}

export function canDeleteAssetFolder(deps: AssetPickerDeps, folderSource: any, assetFolderName: any) {
  if (folderSource !== 'user' || !assetFolderName) return false
  const folderAssets = deps.editorCtx.userAssets.filter(
    (folderAssetRecord: any) => folderAssetRecord.folder === assetFolderName,
  )
  return folderAssets.length > 0 && folderAssets.every((checkedAsset: any) => checkedAsset.source === 'studio3d-export')
}

export function syncAssetFolderOptions(deps: AssetPickerDeps, assetSourceKind: any) {
  const isImageKind = assetSourceKind === 'image',
    activeFolderSource = isImageKind ? deps.editorCtx.imageAssetFolder : deps.editorCtx.effectAssetFolder,
    pickedAssetMenuElement = isImageKind ? deps.imageAssetMenuElement : deps.ibeAssetMenuElement,
    folderSelectElement = isImageKind ? deps.imageAssetFolderSelectElement : deps.ibeAssetFolderElement,
    folderSelectInputElement = isImageKind ? deps.imageAssetUploadHintElement : deps.ibeAssetUploadHintElement,
    folderSelectInput = isImageKind ? '[data-image-asset-source]' : '[data-ibe-asset-source]'
  for (const folderNamesElement of pickedAssetMenuElement.querySelectorAll(folderSelectInput))
    folderNamesElement.classList.toggle(
      'active',
      folderNamesElement.dataset[isImageKind ? 'imageAssetSource' : 'ibeAssetSource'] === activeFolderSource,
    )
  const folderNames = deps.customSelectsBySelectElement.get(folderSelectElement)
  if (folderNames) {
    const userAssetList = activeFolderSource === 'user' ? deps.editorCtx.userAssets : deps.editorCtx.userAssetsState
    ;(folderNames.wrapper.hidden = !userAssetList.some((sourceAssetItem: any) => sourceAssetItem.folder)),
      folderNames.wrapper.hidden && deps.closeCustomSelect(folderNames)
  }
  folderSelectInputElement.hidden = activeFolderSource !== 'user'
}

export function leftFolderName(deps: AssetPickerDeps, rightFolderName: any) {
  const isCurrentFolder = rightFolderName === 'image',
    activeFolderSource = isCurrentFolder ? deps.editorCtx.imageAssetFolder : deps.editorCtx.effectAssetFolder,
    folderSelectElement = isCurrentFolder ? deps.imageAssetFolderSelectElement : deps.ibeAssetFolderElement,
    userAssetList = activeFolderSource === 'user' ? deps.editorCtx.userAssets : deps.editorCtx.userAssetsState,
    sortedFolderNames = [
      ...new Set<string>(
        userAssetList.map((mappedItemsView: any) => String(mappedItemsView.folder ?? '')).filter(Boolean),
      ),
    ].sort((leftFolderLabel: string, rightFolderLabel: string) =>
      leftFolderLabel.localeCompare(rightFolderLabel, 'zh-CN'),
    ),
    assetFolderState = isCurrentFolder ? deps.editorCtx.imageAssetFolderState : deps.editorCtx.effectAssetFolderState,
    nextFolder = sortedFolderNames.includes(assetFolderState) ? assetFolderState : sortedFolderNames[0] || ''
  isCurrentFolder
    ? (deps.editorCtx.imageAssetFolderState = nextFolder)
    : (deps.editorCtx.effectAssetFolderState = nextFolder),
    folderSelectElement.replaceChildren(
      ...sortedFolderNames.map(
        (folderNameToOption) =>
          new Option(folderNameToOption === '.' ? '根目录' : String(folderNameToOption), String(folderNameToOption)),
      ),
    ),
    (folderSelectElement.value = nextFolder),
    deps.loadNavigationIconOptions(folderSelectElement),
    deps.syncAssetFolderOptions(rightFolderName)
}

export function measureAssetImageSize(deps: AssetPickerDeps, measuredAsset: any) {
  return Number(measuredAsset?.width) > 0 && Number(measuredAsset?.height) > 0
    ? Promise.resolve({
        width: Number(measuredAsset.width),
        height: Number(measuredAsset.height),
      })
    : new Promise<{ width: number; height: number }>((resolveImageSize, rejectImageSize) => {
        const image = new Image()
        ;(image.decoding = 'async'),
          image.addEventListener(
            'load',
            () => {
              ;(measuredAsset.width = image.naturalWidth),
                (measuredAsset.height = image.naturalHeight),
                resolveImageSize({
                  width: measuredAsset.width,
                  height: measuredAsset.height,
                })
            },
            {
              once: true,
            },
          ),
          image.addEventListener(
            'error',
            () => rejectImageSize(new Error('无法读取图片尺寸：' + (measuredAsset?.name || ''))),
            {
              once: true,
            },
          ),
          (image.src = deps.resolveAssetFileUrl(measuredAsset))
      })
}

export function applyAssetNaturalSize(
  _deps: AssetPickerDeps,
  assetComponent: any,
  appliedAssetId: any,
  naturalSize: any,
) {
  const buildAssetLayout = (layoutPosition: any, layoutScale: any) => {
    const naturalWidth = Number(layoutPosition?.width || naturalSize.width),
      naturalHeight = Number(layoutPosition?.height || naturalSize.height),
      scaleFactor = clampNumber(Number(layoutScale || 1), 0.01, 5),
      centerY = Number(layoutPosition?.x || 0) + naturalWidth / 2,
      centerYState = Number(layoutPosition?.y || 0) + naturalHeight / 2
    return {
      position: {
        ...(layoutPosition || {}),
        x: centerY - naturalSize.width / 2,
        y: centerYState - naturalSize.height / 2,
        width: naturalSize.width,
        height: naturalSize.height,
      },
      scale: clampNumber((naturalWidth * scaleFactor) / naturalSize.width, 0.01, 5),
    }
  }
  if (
    ((assetComponent.properties = {
      ...(assetComponent.properties || {}),
    }),
    assetComponent.properties.layoutMode === 'fill')
  ) {
    const freeLayout = assetComponent.properties.freeLayout
    if (freeLayout?.position) {
      const filledLayout = buildAssetLayout(freeLayout.position, freeLayout.scale)
      assetComponent.properties.freeLayout = filledLayout
    }
  } else {
    const computedLayout = buildAssetLayout(assetComponent.position, assetComponent.style?.scale)
    ;(assetComponent.position = computedLayout.position),
      (assetComponent.style = {
        ...(assetComponent.style || {}),
        scale: computedLayout.scale,
      })
  }
  assetComponent.properties = {
    ...(assetComponent.properties || {}),
    assetId: appliedAssetId,
    fit: 'contain',
    naturalWidth: naturalSize.width,
    naturalHeight: naturalSize.height,
  }
}

export function readEffectNaturalSize(_deps: AssetPickerDeps, effectSourceComponent: any, fallbackSize: any = null) {
  const effectNaturalWidth = Number(effectSourceComponent?.effectNaturalWidth || fallbackSize?.width || 0),
    effectNaturalHeight = Number(effectSourceComponent?.effectNaturalHeight || fallbackSize?.height || 0)
  return effectNaturalWidth > 0 && effectNaturalHeight > 0
    ? {
        width: effectNaturalWidth,
        height: effectNaturalHeight,
      }
    : null
}

export function probeAssetNaturalSize(deps: AssetPickerDeps, probedComponent: any, probedAsset: any) {
  if (!probedComponent || !probedAsset) return
  const probeKey = probedComponent.id + ':' + probedAsset.assetId
  deps.pendingAssetProbeKeysSet.has(probeKey) ||
    (deps.pendingAssetProbeKeysSet.add(probeKey),
    deps
      .measureAssetImageSize(probedAsset)
      .then((measuredSize: any) => {
        const liveComponent = findComponent(deps.editorCtx.activeProject?.document, probedComponent.id)?.component
        !liveComponent ||
          liveComponent.properties?.assetId !== probedAsset.assetId ||
          ((liveComponent.properties?.layoutMode === 'fill' ||
            (Number(liveComponent.position?.width) === measuredSize.width &&
              Number(liveComponent.position?.height) === measuredSize.height)) &&
            Number(liveComponent.properties?.naturalWidth) === measuredSize.width &&
            Number(liveComponent.properties?.naturalHeight) === measuredSize.height) ||
          deps.mutateDocument((mutatedDocument: any) => {
            const matchedDocumentComponent = findComponent(mutatedDocument, probedComponent.id)?.component
            !matchedDocumentComponent ||
              matchedDocumentComponent.properties?.assetId !== probedAsset.assetId ||
              deps.applyAssetNaturalSize(matchedDocumentComponent, probedAsset.assetId, measuredSize)
          })
      })
      .catch(deps.handleOperationError)
      .finally(() => deps.pendingAssetProbeKeysSet.delete(probeKey)))
}

export function positionImageAssetMenu(deps: AssetPickerDeps, anchorElement = deps.imageAssetButtonElement) {
  if (deps.imageAssetMenuElement.hidden) return
  positionFloatingMenu({
    anchor: anchorElement,
    panel: deps.imageAssetMenuElement,
    optionsElement: deps.imageAssetOptionsElement,
    optionsReserve: 150,
    optionsMinHeight: 80,
    maxHeight: 470,
    gap: 8,
  })
}

export function positionAssetLargePreview(
  deps: AssetPickerDeps,
  hoveredOptionElement: any,
  assetMenuElement = deps.imageAssetMenuElement,
) {
  if (deps.imageAssetLargePreviewImageElement.hidden || !hoveredOptionElement?.isConnected) return
  const optionRect = hoveredOptionElement.getBoundingClientRect(),
    menuRectState = assetMenuElement.getBoundingClientRect(),
    previewRect = deps.imageAssetLargePreviewImageElement.getBoundingClientRect(),
    previewGapPx = 18,
    previewLeftPx =
      menuRectState.left < window.innerWidth / 2
        ? menuRectState.right + previewGapPx
        : menuRectState.left - previewRect.width - previewGapPx
  ;(deps.imageAssetLargePreviewImageElement.style.left =
    clampNumber(previewLeftPx, 12, Math.max(12, window.innerWidth - previewRect.width - 12)) + 'px'),
    (deps.imageAssetLargePreviewImageElement.style.top =
      clampNumber(optionRect.top, 12, Math.max(12, window.innerHeight - previewRect.height - 12)) + 'px')
}

export function scheduleAssetPreview(
  deps: AssetPickerDeps,
  previewAsset: any,
  previewAnchorElement: any,
  previewMenuElement = deps.imageAssetMenuElement,
) {
  !previewAsset ||
    !previewAnchorElement ||
    (clearTimeout(deps.editorCtx.assetPreviewTimeoutId),
    (deps.editorCtx.assetPreviewTimeoutId = window.setTimeout(() => {
      const effectAssetUrl = deps.resolveEffectAssetUrl(previewAsset)
      !effectAssetUrl ||
        previewMenuElement.hidden ||
        !previewAnchorElement.isConnected ||
        ((deps.imageAssetLargePreviewImageElementElement.onload = () =>
          deps.positionAssetLargePreview(previewAnchorElement, previewMenuElement)),
        (deps.imageAssetLargePreviewImageElementElement.src = effectAssetUrl),
        (deps.imageAssetLargePreviewNameElement.textContent = previewAsset.name || previewAsset.relativePath),
        (deps.imageAssetLargePreviewImageElement.hidden = false),
        window.requestAnimationFrame(() => deps.positionAssetLargePreview(previewAnchorElement, previewMenuElement)))
    }, 300)))
}

export function hideAssetLargePreview(deps: AssetPickerDeps) {
  clearTimeout(deps.editorCtx.assetPreviewTimeoutId),
    (deps.editorCtx.assetPreviewTimeoutId = null),
    (deps.imageAssetLargePreviewImageElement.hidden = true),
    (deps.imageAssetLargePreviewImageElementElement.onload = null)
}

/* 图标与工具提示（图标按钮/菜单、提示、剪贴板） */
