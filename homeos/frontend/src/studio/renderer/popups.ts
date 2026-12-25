/** 运行时弹窗 / 实体详情弹窗家族（原 popups.ts 拆出）：摄像头模块、实体详情、焦点/关闭/缩放、情景与天气弹窗。 */

export { showCustomPopup } from './custom-popup'
export { createPopupCameraStage } from './popup-camera'
export {
  popupComponentForEntity,
  showActionPopup,
  showCapabilityDetails,
  showMediaPlayerDetails,
  createBathHeaterLightControl,
  showElectricBedLoadingDetails,
  showElectricBedDetails,
} from './popup-details'
export { openInteraction3dVacuumDetails } from './popup-vacuum-details'
export { showRuntimeDialog, bindRuntimeDialogEscape } from './runtime-dialog-focus'
export { closeRuntimeDialog, bindRuntimeDialogOutsideDismiss } from './runtime-dialog-dismiss'
export { registerRuntimeDialogScale, updateRuntimeDialogScale, clearRuntimeDialogScale } from './runtime-dialog-scale'
export { showScenePopup, showWeatherForecast, showTimeCalendar } from './popup-weather-scene'
