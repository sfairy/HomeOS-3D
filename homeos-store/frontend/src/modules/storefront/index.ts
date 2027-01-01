/** storefront 域根 barrel —— 域的唯一对外出口（跨域只经本 barrel，禁深引用）。路由表只静态消费 `StoreLayout`；首页与认证页由路由懒加载，避免把整片首屏子图拖进入口 chunk。 */
export { default as StoreLayout } from "./layout/StoreLayout.vue";
