import { type DefinedPrompt, definePrompt } from '@xuanxue/evals'
import { readingDefinition, readingMessages } from '../../apps/web/src/features/readings/catalog.ts'
import {
  READING_MAX_OUTPUT_TOKENS,
  type ReadingSampleInput,
  type ResolvedReading,
} from '../readings/prompts.ts'

/**
 * 西方站年度详批 `annual-west` 的评测提示词（annual-report-2027 design 决策 7）。
 * 独立套件的理由同 `readings-annual`：已有套件的版本锁与门槛按各自样本集计算，新组合另起套件。
 * system 与用户消息与线上 `readingMessages` 逐字相同（复算结果已写成 en / es 标签）。
 * - `readings-annual-west@v1` → `annual-west.v1`（线上代码默认）；`readings-annual-west@v2` → `annual-west.v2`（候选，数据档 annual-west.2）。
 */

export const ANNUAL_WEST_COMBOS = ['annual-west.en', 'annual-west.es'] as const
/** 候选：annual-west.v2（west-samples-r1 复核汇总的改进）；线上代码默认仍为 v1，经运行时设置切换 */
export const CANDIDATE_VERSION = 'readings-annual-west@v2'
/** 线上默认的 v1，保留以便与 v2 对照（同一组检查） */
export const V1_VERSION = 'readings-annual-west@v1'

export const comboOf = (input: Pick<ReadingSampleInput, 'kind' | 'locale'>) =>
  `${input.kind}.${input.locale}`

/** 套件版本 → 真实提示词版本 */
export function realVersion(promptVersion: string, input: ReadingSampleInput): string {
  const combo = comboOf(input)
  if (!(ANNUAL_WEST_COMBOS as readonly string[]).includes(combo))
    throw new Error(`Unsupported reading combo ${combo}`)
  if (promptVersion === CANDIDATE_VERSION) return 'annual-west.v2'
  if (promptVersion === V1_VERSION) return 'annual-west.v1'
  throw new Error(`Unknown readings-annual-west prompt version ${promptVersion}`)
}

/** 按样本复算（报告年份由服务端常量决定；请求时间只用于出生日期不晚于请求的校验） */
export function resolveReading(promptVersion: string, input: ReadingSampleInput): ResolvedReading {
  const version = realVersion(promptVersion, input)
  const definition = readingDefinition(input.kind, input.locale, { promptVersion: version })
  if (!definition) throw new Error(`${version} is not registered for ${input.locale}`)
  const recomputed = definition.recompute(input.request, new Date(input.requestDate))
  return { version, definition, recomputed }
}

export function renderReading(promptVersion: string, input: ReadingSampleInput) {
  const { definition, recomputed } = resolveReading(promptVersion, input)
  const [system, user] = readingMessages(definition, recomputed)
  if (!system || !user) throw new Error('readingMessages must return system and user messages')
  return { system: system.text, user: user.text }
}

export const readingsAnnualWestV1: DefinedPrompt<ReadingSampleInput> =
  definePrompt<ReadingSampleInput>({
    id: 'readings-annual-west',
    version: 'v1',
    system: (input) => renderReading(V1_VERSION, input).system,
    user: (input) => renderReading(V1_VERSION, input).user,
    maxOutputTokens: READING_MAX_OUTPUT_TOKENS,
  })

export const readingsAnnualWestV2: DefinedPrompt<ReadingSampleInput> =
  definePrompt<ReadingSampleInput>({
    id: 'readings-annual-west',
    version: 'v2',
    system: (input) => renderReading(CANDIDATE_VERSION, input).system,
    user: (input) => renderReading(CANDIDATE_VERSION, input).user,
    maxOutputTokens: READING_MAX_OUTPUT_TOKENS,
  })
