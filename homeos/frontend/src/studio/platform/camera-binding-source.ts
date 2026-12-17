/** 摄像机的「来源是否配置完整」判定：go2rtc 看地址填没填，否则看有没有绑 HA 实体。go2rtc 来源本来就不需要 HA 实体，所以这里不能只看 `entityId`，否则它会永远被判成「没配好」而既不显示图标也不挂载传输。 */
export function cameraSourceConfigured(cameraBinding: any) {
  return !!(cameraBinding?.cameraSource === 'go2rtc'
    ? String(cameraBinding.go2rtcUrl || '').trim()
    : cameraBinding?.entityId)
}
