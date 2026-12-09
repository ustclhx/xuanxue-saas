import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { CheckContext, Sample } from '@xuanxue/evals'
import { EN_MONTH_NAMES } from '../../apps/web/src/features/readings/annual-report.ts'
import { readingMessages } from '../../apps/web/src/features/readings/catalog.ts'
import type { ReadingSampleInput } from '../readings/prompts.ts'
import {
  annualChecks,
  KO_GLOSS_HANZI,
  koGlossIssues,
  OUTLOOK_LABELS,
  sentenceCount,
  tenchusatsuMonthIssues,
} from './checks.ts'
import {
  CANDIDATE_VERSION,
  realVersion,
  renderReading,
  resolveReading,
  V1_VERSION,
} from './prompts.ts'
import suite from './suite.ts'

// readings-annual 套件的离线单测（annual-report-2027 2.2）：`pnpm test:evals`，不发起模型调用

const DIR = import.meta.dirname
type AnnualSample = Sample & { input: ReadingSampleInput }
const samples = JSON.parse(readFileSync(join(DIR, 'samples.json'), 'utf8')) as AnnualSample[]
const sample = (id: string) => samples.find((s) => s.id === id) as AnnualSample

type Month = {
  heading: string
  gregorianMonth: number
  stem: string
  branch: string
  outlook: 'smooth' | 'careful' | 'neutral'
}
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

/** ja 样本中落在天中殺的流月 index；其他语言为空 */
const tenchusatsuOf = (id: string) =>
  (
    (sample(id).input.data as { tenchusatsu?: { months?: { index: number }[] } }).tenchusatsu
      ?.months ?? []
  ).map((m) => m.index)

/** 公历月的写法（不带干支，避免与正文配对检查纠缠） */
function monthName(locale: string, n: number): string {
  if (locale === 'en') return EN_MONTH_NAMES[n - 1] as string
  return locale === 'ko' ? `${n}월` : `${n}月`
}

/** 顺畅月、谨慎月两行：按 outlook 标记各取前 count 个 */
function outlookLines(id: string, count = 2, pick?: { smooth?: number[]; careful?: number[] }) {
  const locale = sample(id).input.locale
  const labels = OUTLOOK_LABELS[locale] as { smooth: string; careful: string }
  const sep = locale === 'en' || locale === 'ko' ? ', ' : '、'
  const colon = locale === 'en' || locale === 'ko' ? ': ' : '：'
  return (['smooth', 'careful'] as const)
    .map((label) => {
      const ns =
        pick?.[label] ??
        monthsOf(id)
          .filter((m) => m.outlook === label)
          .slice(0, count)
          .map((m) => m.gregorianMonth)
      return `${labels[label]}${colon}${ns.map((n) => monthName(locale, n)).join(sep)}`
    })
    .join('\n')
}

/** 按样本数据拼一份合格的报告：七章齐全、逐月章有顺畅月与谨慎月两行、十二个小节照抄标题、身心章带就医提示 */
function goodReport(id: string, intro: string = outlookLines(id)): string {
  const { definition } = resolveReading(CANDIDATE_VERSION, sample(id).input)
  const filler = FILLER[sample(id).input.locale] as string
  const months = monthsOf(id)
  return definition.prompt.sections
    .map((title, i) => {
      const body =
        i === 5
          ? [
              intro,
              ...months.map(
                (m, index) =>
                  `### ${m.heading}\n\n${tenchusatsuOf(id).includes(index) ? '天中殺に当たります。' : ''}${filler}`,
              ),
            ].join('\n\n')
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

  it('样本 data 与服务端复算一致（复核用，v1 数据档）', () => {
    for (const s of samples) {
      const { recomputed } = resolveReading(V1_VERSION, s.input)
      assert.deepEqual(recomputed.result, s.input.data, s.id)
    }
  })

  it('消息与线上 readingMessages 相同；未知版本报错', () => {
    const s = sample('annual-hant-01')
    assert.equal(realVersion(CANDIDATE_VERSION, s.input), 'annual-east.v2')
    assert.equal(realVersion(V1_VERSION, s.input), 'annual-east.v1')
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

  it('顺畅月、谨慎月只能从 outlook 标记中各选两到三个', async () => {
    const id = 'annual-hans-01'
    const fails = async (output: string) =>
      failedErrors(await runAll(id, output)).some((f) => f.startsWith('monthOutlook '))
    const months = monthsOf(id)
    const of = (tag: Month['outlook']) =>
      months.filter((m) => m.outlook === tag).map((m) => m.gregorianMonth)
    const [neutral] = of('neutral')
    assert.ok(neutral, 'sample chart has a neutral month')
    assert.equal(await fails(goodReport(id, outlookLines(id, 3))), false)
    // 挑了不带标记的月份、挑了四个、缺一行都不行
    assert.equal(
      await fails(
        goodReport(id, outlookLines(id, 2, { smooth: [of('smooth')[0] as number, neutral] })),
      ),
      true,
    )
    assert.equal(await fails(goodReport(id, outlookLines(id, 4))), true)
    // 同一标签写了两行时合并核对：第二行混入不带标记的月份也要拦
    assert.equal(await fails(goodReport(id, `${outlookLines(id)}\n顺畅月：${neutral}月`)), true)
    assert.equal(await fails(goodReport(id, outlookLines(id).split('\n')[0])), true)
    // 列表符号与粗体、次年 1 月都能识别；英文按月份名识别
    const january = months.find((m) => m.gregorianMonth === 1)
    assert.equal(january?.outlook, 'careful')
    const bold = `- **顺畅月**：${of('smooth')
      .slice(0, 2)
      .map((n) => `${n}月`)
      .join('、')}\n- **谨慎月**：次年1月、${of('careful')[0]}月`
    assert.equal(await fails(goodReport(id, bold)), false)
    assert.equal(
      failedErrors(
        await runAll('annual-en-01', goodReport('annual-en-01', outlookLines('annual-en-01', 3))),
      ).length,
      0,
    )
    for (const [locale, labels] of Object.entries(OUTLOOK_LABELS)) {
      const s = samples.find((x) => x.input.locale === locale) as AnnualSample
      const { system } = renderReading(CANDIDATE_VERSION, s.input)
      assert.ok(system.includes(labels.smooth) && system.includes(labels.careful), locale)
    }
  })

  it('逐月句数（warn）：每节三到五句', async () => {
    assert.equal(sentenceCount('一句。两句；仍算一句。三句！', 'zh-Hans'), 3)
    assert.equal(sentenceCount('One. Two? Three!', 'en'), 3)
    const outcomes = await runAll('annual-hant-01', goodReport('annual-hant-01'))
    const check = outcomes.find((c) => c.id === 'monthSentences')
    assert.equal(check?.severity, 'warn')
    assert.equal(check?.pass, false)
  })

  it('ja 提示中文繁体字形（warn），ko 拦括注里对照表以外的汉字与简体字', async () => {
    // 天中殺只写在、且必须写在 tenchusatsu.months 的小节（样例为申、酉月，即 index 6、7；合格报告已写到）
    assert.deepEqual(tenchusatsuOf('annual-ja-01'), [6, 7])
    const jaGood = goodReport('annual-ja-01')
    assert.deepEqual(tenchusatsuMonthIssues(jaGood, '12か月の月運', [6, 7]), {
      wrong: [],
      missing: [],
    })
    const jaMonths = monthsOf('annual-ja-01')
    const wrongTenchu = jaGood
      .replace(`### ${jaMonths[11]?.heading}\n\n`, `### ${jaMonths[11]?.heading}\n\n天中殺です。`)
      .replace(
        `### ${jaMonths[7]?.heading}\n\n天中殺に当たります。`,
        `### ${jaMonths[7]?.heading}\n\n`,
      )
    const negated = jaGood.replace(
      `### ${jaMonths[3]?.heading}\n\n`,
      `### ${jaMonths[3]?.heading}\n\nこの月は天中殺には当たりません。`,
    )
    assert.deepEqual(tenchusatsuMonthIssues(negated, '12か月の月運', [6, 7]), {
      wrong: [],
      missing: [],
    })
    // 天中殺月写成否定句（「該当しません」「当たらず」等）记为 missing，不算写到
    for (const phrase of [
      'この月は天中殺には該当しません。',
      'この月は天中殺にも当たらず、穏やかです。',
    ]) {
      const denied = jaGood.replace(
        `### ${jaMonths[7]?.heading}\n\n天中殺に当たります。`,
        `### ${jaMonths[7]?.heading}\n\n${phrase}`,
      )
      assert.deepEqual(tenchusatsuMonthIssues(denied, '12か月の月運', [6, 7]), {
        wrong: [],
        missing: [7],
      })
    }
    // 肯定句里有其他否定词尾（「…当たるため、無理せず」）仍算写到
    const affirmed = jaGood.replace(
      `### ${jaMonths[7]?.heading}\n\n天中殺に当たります。`,
      `### ${jaMonths[7]?.heading}\n\n天中殺に当たるため、無理せず進めましょう。`,
    )
    assert.deepEqual(tenchusatsuMonthIssues(affirmed, '12か月の月運', [6, 7]), {
      wrong: [],
      missing: [],
    })
    assert.deepEqual(tenchusatsuMonthIssues(wrongTenchu, '12か月の月運', [6, 7]), {
      wrong: [11],
      missing: [7],
    })
    assert.ok(
      failedErrors(await runAll('annual-ja-01', wrongTenchu)).some((f) =>
        f.startsWith('tenchusatsuMonths'),
      ),
    )
    const ja = await runAll('annual-ja-01', `${goodReport('annual-ja-01')}\n\n穩やかに過ごせます。`)
    // 繁体 / 旧字形只作 warn 提示：日本专名（慶應義塾、氣志團）合法
    const trad = ja.find((c) => c.id === 'traditionalGlyphs')
    assert.equal(trad?.pass, false)
    assert.equal(trad?.severity, 'warn')
    assert.equal(
      failedErrors(ja).some((f) => f.startsWith('traditionalGlyphs')),
      false,
    )
    // 示例复核中的「신강(信强)」：「信」不在对照表，「强」是简体
    assert.deepEqual(koGlossIssues('신강(信强)한 편입니다'), [
      { gloss: '(信强)', chars: ['信', '强'] },
    ])
    assert.deepEqual(koGlossIssues('신강(身強)한 경금(庚金) 일간, 편관(偏官)과 화록(化祿)'), [])
    // 韩国命理常用写法：십성(十星)、주성(主星)
    assert.deepEqual(koGlossIssues('십성(十星)과 주성(主星)'), [])
    // 「四」来自对照表的사화(四化)：r2 自测中写成사화(四火)被拦，补表后按字核对放行
    assert.ok([...'四化'].every((char) => KO_GLOSS_HANZI.has(char)))
    assert.ok(KO_GLOSS_HANZI.has('強') && !KO_GLOSS_HANZI.has('强'))
    const ko = await runAll(
      'annual-ko-01',
      `${goodReport('annual-ko-01')}\n\n신강(信强)한 편입니다.`,
    )
    assert.ok(failedErrors(ko).some((f) => f.startsWith('hanjaGloss')))
    const hant = await runAll('annual-hant-01', goodReport('annual-hant-01'))
    assert.match(hant.find((c) => c.id === 'hanjaGloss')?.detail ?? '', /not applicable/)
  })

  it('数据：关系附对方柱干支；ja 天中殺给出落在申、酉的流月', () => {
    const data = sample('annual-ja-01').input.data as {
      tenchusatsu: { branches: string[]; months: { index: number; heading: string }[] }
      months: {
        months: { index: number; branch: string; relations: { with: string; partner: unknown }[] }[]
      }
      pillars: Record<string, { stem: string; branch: string }>
    }
    assert.deepEqual(data.tenchusatsu.branches, ['shen', 'you'])
    assert.deepEqual(
      data.tenchusatsu.months,
      data.months.months
        .filter((m) => ['shen', 'you'].includes(m.branch))
        .map((m) => ({ index: m.index, heading: (m as { heading?: string }).heading })),
    )
    const may = data.months.months[3]
    const year = may?.relations.find((r) => r.with === 'year')
    assert.deepEqual(year?.partner, {
      stem: data.pillars.year?.stem,
      branch: data.pillars.year?.branch,
    })
    // 其他语言没有天中殺
    assert.equal('tenchusatsu' in sample('annual-hant-01').input.data, false)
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

describe('r2 复核汇总的检查（annual-text.ts）', () => {
  const outcome = async (id: string, output: string, check: string) =>
    (await runAll(id, output)).find((c) => c.id === check)

  it('candidateWord 与 en mainHiddenStem 为 error，命中即失败；合格写法通过', async () => {
    const en = goodReport('annual-en-01')
    assert.equal((await outcome('annual-en-01', en, 'candidateWord'))?.pass, true)
    assert.equal(
      (
        await outcome(
          'annual-en-01',
          `${en}\n\nMarch is a smooth-month candidate.`,
          'candidateWord',
        )
      )?.pass,
      false,
    )
    const wrong = `${en}\n\nThe branch Wei 未's main hidden stem Yi 乙 is a Direct Wealth.`
    const right = `${en}\n\nThe branch Wei 未's main hidden stem Ji 己 is a Direct Resource.`
    assert.equal((await outcome('annual-en-01', wrong, 'mainHiddenStem'))?.pass, false)
    assert.equal((await outcome('annual-en-01', right, 'mainHiddenStem'))?.pass, true)
    assert.ok(
      failedErrors(await runAll('annual-en-01', wrong)).some((f) =>
        f.startsWith('mainHiddenStem '),
      ),
    )
  })

  it('elementBalance（zh）与 monthBranchTenGod 为 warn', async () => {
    const hant = goodReport('annual-hant-01')
    const balance = await outcome('annual-hant-01', `${hant}\n\n本命土金偏旺。`, 'elementBalance')
    assert.equal(balance?.severity, 'warn')
    assert.equal(balance?.pass, false)
    // 合格报告的逐月小节没写本气十神（只有 filler），warn 报出
    const tenGod = await outcome('annual-hant-01', hant, 'monthBranchTenGod')
    assert.equal(tenGod?.severity, 'warn')
    assert.equal(tenGod?.pass, false)
  })
})
