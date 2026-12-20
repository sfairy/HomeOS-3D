import type { EditorContext } from './editor-context'

export interface ComponentEditingDeps {
  editorCtx: EditorContext
  addComponentButtonElement: any
  clearComponentSelection: any
  componentMenuElement: any
  componentTemplateListElement: any
  componentTemplateScopeElement: any
  copyComponentPageDialogElement: any
  copyComponentPageFormElement: any
  copyComponentPageMessageElement: any
  copyComponentPageNameElement: any
  copyComponentPageProjectFieldElement: any
  copyComponentPageProjectSelectElement: any
  copyComponentPageScopeSelectElement: any
  copyComponentPageSubmitElement: any
  copyComponentPageTargetElement: any
  copyComponentPageTargetLabelElement: any
  copyComponentResolutionSummaryElement: any
  copyComponentScaleOptionsElement: any
  copyComponentSuccessDialogElement: any
  copyComponentSuccessMessageElement: any
  copyTargetsForDocument: any
  coverMotorButtonElement: any
  currentPage: any
  deleteComponentDialogElement: any
  deleteComponentNameElement: any
  findCommonCopyTargets: any
  getDocumentCanvasSize: any
  handleOperationError: any
  historyEntry: any
  loadNavigationIconOptions: any
  mutateDocument: any
  openComponentMenu: any
  pageComponentListElement: any
  pageSelectElement: any
  prependGroupBackButton: any
  removalPageEntry: (...args: any[]) => any[]
  renderComponentList: any
  renderComponentLists: any
  renderCopyComponentDialog: any
  renderCopyScaleOptions: any
  renderCopyTargetOptions: any
  requestJson: any
  normalizeHexColor: any
  selectComponent: any
  setComponentScope: any
  setComponentsVisibility: any
  setSettingsMessage: any
  sharedComponentListElement: any
  showPageComponentsElement: any
  showSharedComponentsElement: any
  syncAddComponentButton: any
  syncRendererSelection: any
}
