/**
 * 稳定静态资源的逐文件内容版本（`?v=<16 位内容哈希>`）。
 *
 * 实现与授权商店共用 `@homeos/shared/utils/asset-version`；这里保留原路径作为
 * `kernel/**` 与 `studio/**` 的稳定入口，不触发 `check:studio-deps` 的边界检查。
 */
export {
  assetVersionFor,
  resetAssetRevisionCache,
  stripAssetUrlSuffix,
  versionedAssetUrl,
} from '@homeos/shared/utils/asset-version'
