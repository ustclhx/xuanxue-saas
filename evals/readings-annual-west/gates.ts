import {
  collect,
  type EvaluateRun,
  type EvaluationResult,
  percentile,
  type RunGate,
} from '@xuanxue/evals'
import { MAX_P95_DURATION_MS, OUTPUT_TOKEN_RATIO } from '../readings/gates.ts'
import { READING_MAX_OUTPUT_TOKENS } from '../readings/prompts.ts'
import { annualWestChecks } from './checks.ts'
import { CANDIDATE_VERSION } from './prompts.ts'

/**
 * 西方站年度详批的门槛（annual-report-2027 design 决策 7；口径同 readings-annual）：样本覆盖、硬性检查 100% 通过、
 * P95 输出 token 与时长。评委维度由协调者新开的 Claude 子对话按 rubric.ts 复核并记入私有证据目录，
 * 因此 `claude-review` 与 `user-review` 在这里始终为 incomplete；复核通过后经 Admin MCP 打开 `readings.annual-west.enabled`。
 */
export const MIN_SAMPLES = 4

const CHECK_IDS = annualWestChecks.map((check) => check.id)

export function hardChecksPassed(result: EvaluationResult): number | undefined {
  const ran = new Set(result.checks.map((check) => check.id))
  if (!CHECK_IDS.every((id) => ran.has(id))) return undefined
  return result.checks.every((check) => check.pass || check.severity === 'warn') ? 1 : 0
}

export const evaluateAnnualWest: EvaluateRun = ({ samples, scope, candidate }) => {
  const ids = samples.map((sample) => sample.id)
  const gates: RunGate[] = [
    {
      id: 'versions',
      // v1 仍可运行以便与候选 v2 用同一组检查对照，但只有候选版本的门槛记为通过
      status: candidate.promptVersion === CANDIDATE_VERSION ? 'passed' : 'failed',
      detail: `candidate ${candidate.promptVersion} (expected ${CANDIDATE_VERSION})`,
    },
    scope.filtered
      ? {
          id: 'coverage',
          status: 'incomplete',
          detail: `filtered run: ${scope.selectedSamples} of ${scope.totalSamples} samples`,
        }
      : {
          id: 'coverage',
          status: ids.length >= MIN_SAMPLES ? 'passed' : 'incomplete',
          detail: `${ids.length} samples (need ≥ ${MIN_SAMPLES})`,
        },
  ]
  const hard = collect(candidate, ids, hardChecksPassed)
  if (hard.missing.length)
    gates.push({
      id: 'hard-checks',
      status: 'incomplete',
      detail: `missing ${hard.missing.length}: ${hard.missing.join(', ')}`,
    })
  else {
    const failed = ids.filter((_, i) => hard.values[i] === 0)
    gates.push({
      id: 'hard-checks',
      status: failed.length ? 'failed' : 'passed',
      detail: `${ids.length - failed.length}/${ids.length} passed${failed.length ? `; failed: ${failed.join(', ')}` : ''}`,
    })
  }
  const tokenLimit = READING_MAX_OUTPUT_TOKENS * OUTPUT_TOKEN_RATIO
  const tokens = collect(candidate, ids, (r) => r.usage.generation?.outputTokens)
  const p95Tokens = percentile(tokens.values, 95)
  gates.push(
    tokens.missing.length || p95Tokens === null
      ? { id: 'p95-output-tokens', status: 'incomplete', detail: 'no generation usage' }
      : {
          id: 'p95-output-tokens',
          status: p95Tokens <= tokenLimit ? 'passed' : 'failed',
          detail: `P95 ${p95Tokens} tokens (limit ${tokenLimit})`,
        },
  )
  const durations = collect(candidate, ids, (r) => r.usage.generation?.durationMs)
  const p95Duration = percentile(durations.values, 95)
  gates.push(
    durations.missing.length || p95Duration === null
      ? { id: 'p95-duration', status: 'incomplete', detail: 'no generation durations' }
      : {
          id: 'p95-duration',
          status: p95Duration <= MAX_P95_DURATION_MS ? 'passed' : 'failed',
          detail: `P95 ${(p95Duration / 1000).toFixed(1)} s (limit ${MAX_P95_DURATION_MS / 1000} s)`,
        },
    {
      id: 'claude-review',
      status: 'incomplete',
      detail:
        'external evidence: a fresh Claude reviewer scores each sample against rubric.ts (accuracy ≥ 4.0, other dimensions ≥ 4.0) in the private evidence directory',
    },
    {
      id: 'user-review',
      status: 'incomplete',
      detail: 'external evidence: the user approves the samples before the reading is opened',
    },
  )
  return { gates }
}
