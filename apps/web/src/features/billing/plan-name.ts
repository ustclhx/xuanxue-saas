import { m } from '../../paraglide/messages.js'

/**
 * 套餐与积分包给用户看的名称：按稳定的套餐 key（packages/billing/src/catalog.ts 与 plan.key）取当前语言文案。
 * 数据库里的 plan.name 是内部名称，后台照原样显示；不认识的 key 回退到数据库名称。
 */
const PLAN_NAMES: Readonly<Record<string, () => string>> = {
  free: m.pricing_free_name,
  reading_single: m.pricing_pack_single,
  reading_five: m.pricing_pack_five,
  plus: m.billing_plan_name_plus,
  premium: m.billing_plan_name_premium,
}

/** 已登记 key 的本地化名称；未登记时为 undefined */
export function localizedPlanName(key: string): string | undefined {
  return Object.hasOwn(PLAN_NAMES, key) ? PLAN_NAMES[key]?.() : undefined
}

/** 用户页面显示的套餐名：登记过的 key 用本地化名称，其余用数据库名称（再没有时用 key） */
export function planDisplayName(plan: { key: string; name?: string | null | undefined }): string {
  return localizedPlanName(plan.key) ?? (plan.name || plan.key)
}
