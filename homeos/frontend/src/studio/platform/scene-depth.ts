/** 入口场景的「动效档位」开关：给 `<html>` 挂 `.hos-touch` / 写 `data-hos-motion`。必须在首帧前跑完：登录 / 注册 / 授权场景的样式里有整组 ``html[data-hos-motion=…] …`` 规则（手持档关重动效 / 平板只放行纯 transform·opacity 的环境动效），而这些规则只能靠这个属性生效。 */
import { applyTouchProfile, watchTouchMotion } from '@homeos/shared/scene/touch-profile'

applyTouchProfile()
// 设备工具栏开关 / iPad 插拔妙控键盘 / 系统切换「减少动态效果」都会让媒体查询在页面存活期间改口。重算只往更省的一档走（见 touch-profile.ts 的「单调降级」）：双向切换会让同一批动画半路开又关，那本身就是闪烁。
watchTouchMotion()
