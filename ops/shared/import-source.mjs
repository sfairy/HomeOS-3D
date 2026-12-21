#!/usr/bin/env node
/** 自检脚本动态加载 TS 源码的统一入口：模块路径缺失时给出明确的模块名与文件路径，而不是裸 `ERR_MODULE_NOT_FOUND`。 */
export async function importSourceModule(target, label = target) {
  try {
    return await import(target)
  } catch (error) {
    const code = error?.code ?? ''
    const message = String(error?.message ?? '')
    if (
      code === 'ERR_MODULE_NOT_FOUND' ||
      code === 'MODULE_NOT_FOUND' ||
      code === 'ERR_UNSUPPORTED_DIR_IMPORT' ||
      /Cannot find (module|package)/i.test(message)
    ) {
      throw new Error(`自检源码加载失败：${label}（${target}）—— 文件不存在或依赖导入路径写错：${message}`, {
        cause: error,
      })
    }
    throw error
  }
}
