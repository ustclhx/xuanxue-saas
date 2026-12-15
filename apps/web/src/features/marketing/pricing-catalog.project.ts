import { readReadingCatalog } from '../readings/availability.ts'
import type { PricingReadingEntry } from './pricing-data.ts'
import type { PricingReader } from './pricing-read.ts'

/**
 * 项目随公开定价目录一起缓存的服务端数据：详批开放状态的原始数据（运行时设置 `readings.<kind>.*` 与选定的模型），
 * 定价页据此按当前请求的站点、语言与 AI 配置判定详批是否开放（readings/availability.ts）。
 * 本文件归项目所有，template-sync 不覆盖。
 *
 * readPricingCatalog 在同一个只读事务（同一数据库快照）里调用 readProjectPricingData，
 * 只用传入的 `tx` 查询；结果和套餐、价格一起进入：
 * 共享缓存 `pricing:catalog:v1`、实例内存，以及构建快照的服务端副本。
 * 构建快照只有在构建期连得上数据库时才带这份数据：部署构建读不到库（只有仓库示例），或滚动升级时共享缓存里
 * 还是旧版本写入的目录，都没有 `project` 键。缺这个键按「未确认」处理，不当成「未开放」（pricing.server.ts）。
 * 它不下发浏览器：公开响应 readMarketingPricing 去掉它，构建快照的客户端副本也不含它；
 * 服务端用 readProjectPricing(runtime)（pricing.server.ts）取用。
 * 读库受同一个 3 秒截止约束；这里抛错时整次目录刷新失败并保留原目录。
 */
export interface ProjectPricingData {
  readonly readings: readonly PricingReadingEntry[]
}

/**
 * 目录是否带齐项目附加数据。缺的目录（旧版本写入、构建快照）由 pricing-cache.server.ts 当作需要刷新：
 * 与到期刷新共用同一后台调度、互斥与失败退避；本地缺时每次都再查共享缓存，另一实例补齐后马上可见。
 */
export function projectPricingComplete(catalog: { readonly project?: ProjectPricingData }) {
  return catalog.project !== undefined
}

export async function readProjectPricingData(tx: PricingReader): Promise<ProjectPricingData> {
  return { readings: await readReadingCatalog(tx) }
}
