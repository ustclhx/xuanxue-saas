import type { PricingCatalog, PricingReadingEntry } from './pricing-data.ts'
import { pricingSnapshot } from './pricing-snapshot.ts'

/** Vite 将构建时读取的详批开放数据（设置与模型）只嵌入 Worker 产物，数据库不可用且缓存为空时作兜底。 */
declare const __PRICING_READINGS_SNAPSHOT__: readonly PricingReadingEntry[]

/** 服务端的完整构建快照：公开套餐与价格，加上详批开放数据 */
export const serverPricingSnapshot: PricingCatalog = {
  ...pricingSnapshot,
  // 单元测试不经 Vite 构建替换，没有这个常量时按未开放处理
  readings:
    typeof __PRICING_READINGS_SNAPSHOT__ === 'undefined' ? [] : __PRICING_READINGS_SNAPSHOT__,
}
