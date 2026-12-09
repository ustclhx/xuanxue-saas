import type { AnnualRelationType, MonthlyMonth, MonthlyRelation, PillarKey } from '@xuanxue/bazi'

/**
 * 关键月预告（annual-report-2027 design 决策 4）：十二流月里与本命四柱关系最强的一个月。
 * 只看与本命各柱的关系（不含流年 `annual` 与大运），按关系轻重加权：冲最重，刑与六合次之，三合与天干五合最轻；
 * 同分取较早的月份。十二个月都与本命无关时返回 null，页面不显示这一块。
 */
const WEIGHT: Readonly<Record<AnnualRelationType, number>> = {
  clash: 3,
  punish: 2,
  sixCombine: 2,
  triad: 1,
  stemCombine: 1,
}

const PILLARS: readonly PillarKey[] = ['year', 'month', 'day', 'hour']

export type NatalRelation = { with: PillarKey; type: AnnualRelationType }

export function natalRelations(month: Pick<MonthlyMonth, 'relations'>): NatalRelation[] {
  return month.relations.filter(
    (relation: MonthlyRelation): relation is NatalRelation =>
      (PILLARS as readonly string[]).includes(relation.with) && relation.type in WEIGHT,
  )
}

export function pickKeyMonth<M extends Pick<MonthlyMonth, 'relations'>>(
  months: readonly M[],
): M | null {
  let best: M | null = null
  let bestScore = 0
  for (const month of months) {
    const score = natalRelations(month).reduce((sum, relation) => sum + WEIGHT[relation.type], 0)
    if (score > bestScore) {
      best = month
      bestScore = score
    }
  }
  return best
}
