/** storefront 域根 barrel —— 域的唯一对外出口（跨域只经本 barrel，禁深引用）。`catalog/` 商品目录与详情：`ProductsView` / `ItemView` + 目录 store + 竞态守卫 */
export { default as StoreLayout } from "./layout/StoreLayout.vue";
export { default as HomeView } from "./home/views/HomeView.vue";
export { default as AuthView } from "./auth/views/AuthView.vue";
