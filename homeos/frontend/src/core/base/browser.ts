/**
 * 浏览器侧的两个小副作用：触发文件下载、给异步请求编号防竞态。
 *
 * ## 为什么单独成一个文件（原 `misc.ts` 的另一半）
 *
 * `misc.ts` 把六个互不相关的东西塞在一起：数值收敛、JSON 解析、深拷贝、对象 id、
 * 文件下载、请求序号。前四类是**纯值变换**（已移到 `values.ts`），这两类会
 * 碰 `document` / 依赖调用顺序 —— 混在 `misc` 里时，「这个文件能不能在 node 里跑」
 * 得逐个函数看。分开后 `values.ts` 可在任何环境求值，本文件才需要 DOM。
 */

/**
 * 下载 Blob 为本地文件（通过临时 a 标签触发）。
 * @param blob 文件内容
 * @param filename 保存的文件名
 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  // 立即回收：`click()` 是同步派发的，下载已开始，URL 不再需要。
  URL.revokeObjectURL(url)
}

/**
 * 防止异步请求竞态：仅最新序号可写回状态。
 *
 * 用法：发起请求前 `const s = seq.next()`，响应回来后 `if (!seq.isCurrent(s)) return`
 * ——先发后到的旧响应被丢弃，避免「切了页签还写回上一页的数据」。
 *
 * @returns {next, isCurrent} — next 返回新序号，isCurrent 判断给定序号是否为最新
 */
export function createFetchSequence() {
  let seq = 0
  return {
    next(): number {
      seq += 1
      return seq
    },
    isCurrent(s: number): boolean {
      return s === seq
    },
  }
}
