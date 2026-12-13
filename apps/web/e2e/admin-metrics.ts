import { METRICS_VERSION, type MetricsSql } from '@xuanxue/db'
import { markMetricsVerified } from '../test/metrics-verified.ts'
import { fixtureDb } from './fixtures.ts'

export const DAY_MS = 86_400_000

export interface SeedDay {
  day: string
  registrations: number
  creditsConsumed: number
  oneTime: number
  subscription: number
}

export const isoDay = (offset: number) =>
  new Date(
    Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) +
      offset * DAY_MS,
  )
    .toISOString()
    .slice(0, 10)

/** 同一次漏斗刷新：所有行的完成标记相同，付费转化才算可信 */
const FUNNEL_THROUGH = new Date().toISOString()

/** 一行逐日汇总；current 为 true 的行算入本期付款（cohort_paid） */
export async function insertDay(
  sql: MetricsSql,
  seed: SeedDay & {
    paid?: number
    funnelThrough?: string | null | undefined
    revenueOneTime?: Record<string, number>
    refundsOneTime?: Record<string, number>
  },
) {
  await sql`insert into metrics_daily (day,registrations,total_users,total_workspaces,paid_workspaces,mrr_by_currency,credits_consumed,overage_absorbed,overage_by_model,text_completed,text_failed,text_aborted,media_succeeded,media_failed,revenue_one_time,revenue_subscription,refunds_one_time,cohort_activated,cohort_paid,funnel_through,metrics_version,data_through)
    values (${seed.day},${seed.registrations},10,5,1,${sql.json({ USD: 1200 })},${seed.creditsConsumed},3,${sql.json({ 'e2e-model': 3 })},10,1,0,0,0,${sql.json(seed.revenueOneTime ?? { USD: seed.oneTime })},${sql.json({ USD: seed.subscription })},${sql.json(seed.refundsOneTime ?? {})},1,${seed.paid ?? 0},${seed.funnelThrough === undefined ? FUNNEL_THROUGH : seed.funnelThrough},${METRICS_VERSION},${new Date(Date.parse(`${seed.day}T00:00:00Z`) + DAY_MS).toISOString()})`
  await markMetricsVerified(sql, [seed.day])
}

/** 分站概况没有汇总时只显示提示。需要指标卡或滚动长页面的用例共用同一天的全站与西方站汇总。 */
export async function seedWestMetrics() {
  const sql = fixtureDb()
  const day = isoDay(-1)
  try {
    await sql.begin(async (tx) => {
      await insertDay(tx, {
        day,
        registrations: 12,
        creditsConsumed: 10,
        oneTime: 100,
        subscription: 0,
      })
      await tx`insert into metrics_daily_site select (jsonb_populate_record(null::metrics_daily_site,
        to_jsonb(m) || '{"site":"west"}'::jsonb)).* from metrics_daily m where m.day = ${day}`
    })
  } finally {
    await sql.end()
  }
  return async () => {
    const sql = fixtureDb()
    try {
      await sql.begin(async (tx) => {
        await tx`delete from metrics_daily_site where day = ${day} and site = 'west'`
        await tx`delete from metrics_daily where day = ${day}`
      })
    } finally {
      await sql.end()
    }
  }
}
