/** 认证页入口聚合。它们只在未登录路径上出现，**必须**走动态 import：一旦被 `router/index.ts` 静态引入，整个认证子图（实测 128,337B raw / 40,450B gzip）会进 Vite 的入口依赖图，`index.html` 的 `modulepreload` 就把它带到**每一页**的首屏关键路径上 —— 总览、3D 展示、工作室都在下载自己永远用不到的表单代码。 */
export { default as LoginView } from '../../views/LoginView.vue'
export { default as RegisterView } from '../../views/RegisterView.vue'
export { default as ResetPasswordView } from '../../views/ResetPasswordView.vue'
export { default as LicenseView } from '../../../license/views/LicenseView.vue'
