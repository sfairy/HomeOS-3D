/**
 * 公开系统配置请求。
 *
 * 独立成模块而不并入 `@/kernel/http` 桶：配置状态在初始化期需要动态 import 它来打破
 * `config → system-api → client → config` 的值循环；若走桶文件，桶已被全站静态引用，
 * 动态 import 只会退化成同一 chunk 的无效分包（构建告警 INEFFECTIVE_DYNAMIC_IMPORT）。
 */
import type { AxiosRequestConfig } from 'axios'
import { apiGet } from './client'

/** 获取未登录可见的公开系统配置。 */
export function fetchPublicSystemConfig<T = unknown>(config?: AxiosRequestConfig) {
  return apiGet<T>('/system/config/public', config)
}
