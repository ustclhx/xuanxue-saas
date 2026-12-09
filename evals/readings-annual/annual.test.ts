import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { CheckContext, Sample } from '@xuanxue/evals'
import { readingMessages } from '../../apps/web/src/features/readings/catalog.ts'
import type { ReadingSampleInput } from '../readings/prompts.ts'
import { annualChecks } from './checks.ts'
import { CANDIDATE_VERSION, realVersion, renderReading, resolveReading } from './prompts.ts'
import suite from './suite.ts'

// readings-annual 套件的离线单测（annual-report-2027 2.2）：`pnpm test:evals`，不发起模型调用

const DIR = import.meta.dirname
type AnnualSample = Sample & { input: ReadingSampleInput }
const samples = JSON.parse(readFileSync(join(DIR, 'samples.json'), 'utf8')) as AnnualSample[]
const sample = (id: string) => samples.find((s) => s.id === id) as AnnualSample

type Month = { heading: string; gregorianMonth: number; stem: string; branch: string }
const monthsOf = (id: string) =>
  (
    resolveReading(CANDIDATE_VERSION, sample(id).input).recomputed.result.months as {
      months: Month[]
    }
  ).months

const FILLER: Record<string, string> = {
  'zh-Hant': '這段以命盤資料說明今年較順與較需留意的節奏，只談傾向。',
  'zh-Hans': '这段以命盘资料说明今年较顺与较需留意的节奏，只谈倾向。',
  ko: '이 부분은 명식 자료를 바탕으로 올해의 흐름과 조심할 시기를 경향으로만 설명합니다.',
  ja: 'この部分では命式のデータをもとに、今年の流れと気をつけたい時期を傾向としてまとめています。',
  en: 'This part reads the chart data as a gentle tendency for the year, pointing to steadier stretches and months that call for more care.',
}

/** 按样本数据拼一份合格的报告：七章齐全、逐月章十二个小节照抄标题、身心章带就医提示 */
function goodReport(id: string): string {
  const { definition } = resolveReading(CANDIDATE_VERSION, sample(id).input)
  const filler = FILLER[sample(id).input.locale] as string
  const months = monthsOf(id)
  return definition.prompt.sections
    .map((title, i) => {
      const body =
        i === 5
          ? months.map((m) => `### ${m.heading}\n\n${filler}`).join('\n\n')
          : title === definition.healthSection?.title
            ? `${filler}\n\n${definition.healthSection.notice}`
            : filler
      return `## ${title}\n\n${body}`
    })
    .join('\n\n')
}

async function runAll(id: string, output: string) {
  const prompt = { promptVersion: CANDIDATE_VERSION } as CheckContext['prompt']
  const outcomes: { id: string; pass: boolean; severity: string; detail?: string | undefined }[] =
    []
  for (const check of annualChecks) {
    const r = await check.run({ output, sample: sample(id), prompt, expect: undefined })
    outcomes.push({
      id: check.id,
      pass: r.pass,
      severity: check.severity ?? 'error',
      detail: r.detail,
    })
  }
  return outcomes
}
const failedErrors = (outcomes: Awaited<ReturnType<typeof runAll>>) =>
  outcomes.filter((c) => !c.pass && c.severity === 'error').map((c) => `${c.id} ${c.detail ?? ''}`)

describe('样本与提示词', () => {
  it('6 个样本：首页样例命盘五种语言各一份，另一份不知道时辰', () => {
    assert.equal(suite.name, 'readings-annual')
    assert.equal(samples.length, 6)
    assert.equal(new Set(samples.map((s) => s.id)).size, samples.length)
    assert.equal(samples.filter((s) => s.tags?.includes('sample-report')).length, 5)
    assert.deepEqual(
      new Set(samples.filter((s) => s.tags?.includes('sample-report')).map((s) => s.input.locale)),
      new Set(['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en']),
    )
    const noHour = samples.filter((s) => (s.input.request as { time: unknown }).time === null)
    assert.equal(noHour.length, 1)
    // 不知道时辰时省略紫微块（不是 null）
    assert.equal('ziwei' in (noHour[0]?.input.data ?? {}), false)
    assert.equal('ziwei' in (samples[0]?.input.data ?? {}), true)
  })

  it('样本 data 与服务端复算一致（复核用）', () => {
    for (const s of samples) {
      const { recomputed } = resolveReading(CANDIDATE_VERSION, s.input)
      assert.deepEqual(recomputed.result, s.input.data, s.id)
    }
  })

  it('消息与线上 readingMessages 相同；未知版本报错', () => {
    const s = sample('annual-hant-01')
    assert.equal(realVersion(CANDIDATE_VERSION, s.input), 'annual-east.v1')
    assert.throws(() => realVersion('readings-annual@v0', s.input))
    const { definition, recomputed } = resolveReading(CANDIDATE_VERSION, s.input)
    const [system, user] = readingMessages(definition, recomputed)
    assert.deepEqual(renderReading(CANDIDATE_VERSION, s.input), {
      system: system?.text,
      user: user?.text,
    })
  })
})

describe('检查', () => {
  it('合格报告通过全部 error 级检查', async () => {
    for (const s of samples)
      assert.deepEqual(failedErrors(await runAll(s.id, goodReport(s.id))), [], s.id)
  })

  it('逐月结构与线上验收同一函数；正文配对只在评测里拦，交节前语境不误判', async () => {
    const base = goodReport('annual-hant-01')
    const first = monthsOf('annual-hant-01')[0]?.heading as string
    const failed = async (output: string) => failedErrors(await runAll('annual-hant-01', output))
    const fails = async (output: string, id: string) =>
      (await failed(output)).some((f) => f.startsWith(`${id} `))
    assert.equal(await fails(base.replace(`### ${first}\n`, ''), 'monthStructure'), true)
    assert.equal(
      await fails(base.replace(`### ${first}`, `### ${first}（旁注）`), 'monthStructure'),
      true,
    )
    assert.equal(await fails(`${base}\n\n7月是戊申月。`, 'monthConsistency'), true)
    assert.equal(await fails(`${base}\n\n7月是戊申月。`, 'monthStructure'), false)
    assert.deepEqual(await failed(`${base}\n\n8月（丁未月末，至立秋才轉入戊申月）較順。`), [])
  })

  it('语言专属检查只在对应语言运行', async () => {
    const hant = await runAll('annual-hant-01', goodReport('annual-hant-01'))
    for (const id of ['kana', 'wording'])
      assert.match(hant.find((c) => c.id === id)?.detail ?? '', /not applicable/)
    const en = await runAll(
      'annual-en-01',
      `${goodReport('annual-en-01')}\n\n这是一整句中文正文，不该出现在英文报告里，再多写几个字凑够比例。`.repeat(
        3,
      ),
    )
    assert.ok(failedErrors(en).some((f) => f.startsWith('script')))
  })
})
