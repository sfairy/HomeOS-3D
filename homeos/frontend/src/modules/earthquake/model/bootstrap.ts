/** 地震域启动叶子入口：只暴露主壳 / 设置面板需要的启动与状态 composable，避免经域根 barrel 拉入浮层与历史图表。 */
export {
  useEarthquakeBootstrap,
  useEarthquakeStatusQuery,
  reopenEarthquakeWizard,
} from '../composables/use-earthquake'
export { syncEarthquakeHomeCoordsFromHa } from './ha-coords'
