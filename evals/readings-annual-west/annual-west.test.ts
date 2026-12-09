import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { CheckContext, Sample } from '@xuanxue/evals'
import { readingMessages } from '../../apps/web/src/features/readings/catalog.ts'
import type { ReadingSampleInput } from '../readings/prompts.ts'
import { annualWestChecks, OUTLOOK_LABELS } from './checks.ts'
import {
  CANDIDATE_VERSION,
  realVersion,
  renderReading,
  resolveReading,
  V1_VERSION,
} from './prompts.ts'
import suite from './suite.ts'

// readings-annual-west 套件的离线单测（annual-report-2027 7.2）：`pnpm test:evals`，不发起模型调用

const DIR = import.meta.dirname
type WestSample = Sample & { input: ReadingSampleInput }
const samples = JSON.parse(readFileSync(join(DIR, 'samples.json'), 'utf8')) as WestSample[]
const sample = (id: string) => samples.find((s) => s.id === id) as WestSample

type Month = { heading: string; month: string; personalMonth: { value: number }; outlook: string }
type Data = {
  personalYear: { value: number }
  mercuryRetrogrades: { from: string; to: string; signs: string[]; houses: string[] | null }[]
  birthTimeAndPlaceKnown: boolean
  months: Month[]
}
const dataOf = (id: string) =>
  resolveReading(CANDIDATE_VERSION, sample(id).input).recomputed.result as unknown as Data

const FILLER: Record<string, string> = {
  en: 'This part reads the numbers as a gentle tendency for the year. It points to steadier stretches and to weeks that call for more review. Each idea stays practical and calm.',
  es: 'Esta parte lee los números como una tendencia suave del año. Señala tramos más estables y semanas que piden más revisión. Cada idea se mantiene práctica y tranquila.',
}
const SMOOTH_TAGS = new Set(['smooth-month candidate', 'candidato a mes más fluido'])
const CAREFUL_TAGS = new Set(['careful-month candidate', 'candidato a mes de más atención'])

/** 顺畅月、谨慎月两行：按 outlook 标记各取前 count 个，写成「<月> (Personal Month N)」 */
function outlookLines(id: string, pick?: { smooth?: number[]; careful?: number[] }) {
  const locale = sample(id).input.locale
  const labels = OUTLOOK_LABELS[locale] as { smooth: string; careful: string }
  const months = dataOf(id).months
  // 「(<个人月> N)」取自复算给出的小标题后半，西语正文按小写写月名与「mes personal」
  const write = (n: number) => {
    const m = months[n - 1] as Month
    const label = m.heading.split(' · ')[1] ?? ''
    return locale === 'es'
      ? `${m.month.toLowerCase()} (${label.toLowerCase()})`
      : `${m.month} (${label})`
  }
  const of = (tags: Set<string>) =>
    months.flatMap((m, i) => (tags.has(m.outlook) ? [i + 1] : [])).slice(0, 2)
  return [
    `${labels.smooth}: ${(pick?.smooth ?? of(SMOOTH_TAGS)).map(write).join(', ')}`,
    `${labels.careful}: ${(pick?.careful ?? of(CAREFUL_TAGS)).map(write).join(', ')}`,
  ].join('\n')
}

/** 逐月章开头的水逆段：按数据逐个窗口写起止、星座与宫位 */
function windowsParagraph(id: string, skip = -1): string {
  const es = sample(id).input.locale === 'es'
  return dataOf(id)
    .mercuryRetrogrades.filter((_, i) => i !== skip)
    .map((w) => {
      const houses = w.houses?.length
        ? es
          ? `, en tu ${w.houses.join(' y ')}`
          : `, in your ${w.houses.join(' and ')}`
        : ''
      return es
        ? `Mercurio retrógrado va de ${w.from} a ${w.to}, por ${w.signs.join(' y ')}${houses}.`
        : `Mercury retrograde runs from ${w.from} to ${w.to}, through ${w.signs.join(' and ')}${houses}.`
    })
    .join(' ')
}

/** 按样本数据拼一份合格的报告：五章齐全、逐月章有水逆段与两行候选月、十二个小节照抄标题 */
function goodReport(
  id: string,
  outlook: string = outlookLines(id),
  extra = '',
  windows: string = windowsParagraph(id),
): string {
  const intro = `${windows}\n\n${outlook}`
  const { definition } = resolveReading(CANDIDATE_VERSION, sample(id).input)
  const filler = FILLER[sample(id).input.locale] as string
  return definition.prompt.sections
    .map((title, i) => {
      const body =
        i === 3
          ? [intro, ...dataOf(id).months.map((m) => `### ${m.heading}\n\n${filler}`)].join('\n\n')
          : i === 0
            ? `${filler}${extra}`
            : filler
      return `## ${title}\n\n${body}`
    })
    .join('\n\n')
}

async function runAll(id: string, output: string) {
  const prompt = { promptVersion: CANDIDATE_VERSION } as CheckContext['prompt']
  const outcomes: { id: string; pass: boolean; severity: string; detail?: string | undefined }[] =
    []
  for (const check of annualWestChecks) {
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
const failedIds = async (id: string, output: string) =>
  (await runAll(id, output)).filter((c) => !c.pass && c.severity === 'error').map((c) => c.id)

describe('样本与提示词', () => {
  it('4 个样本：里斯本样例 en、es 各一份（示例报告用），只有生日的 en、es 各一份', () => {
    assert.equal(suite.name, 'readings-annual-west')
    assert.equal(samples.length, 4)
    assert.equal(new Set(samples.map((s) => s.id)).size, samples.length)
    const reports = samples.filter((s) => s.tags?.includes('sample-report'))
    assert.deepEqual(new Set(reports.map((s) => s.input.locale)), new Set(['en', 'es']))
    const bare = samples.filter((s) => s.tags?.includes('birthday-only'))
    assert.deepEqual(new Set(bare.map((s) => s.input.locale)), new Set(['en', 'es']))
    for (const s of bare) assert.equal(dataOf(s.id).birthTimeAndPlaceKnown, false)
    for (const s of reports) assert.equal(dataOf(s.id).birthTimeAndPlaceKnown, true)
  })

  it('样本 data 与服务端复算一致（复核用，v1 数据档）', () => {
    for (const s of samples) {
      const { recomputed } = resolveReading(V1_VERSION, s.input)
      assert.deepEqual(recomputed.result, s.input.data, s.id)
    }
  })

  it('消息与线上 readingMessages 相同；未知版本报错', () => {
    const s = sample('annual-west-es-01')
    assert.equal(realVersion(CANDIDATE_VERSION, s.input), 'annual-west.v2')
    assert.equal(realVersion(V1_VERSION, s.input), 'annual-west.v1')
    assert.throws(() => realVersion('readings-annual-west@v0', s.input))
    const { definition, recomputed } = resolveReading(CANDIDATE_VERSION, s.input)
    const [system, user] = readingMessages(definition, recomputed)
    assert.deepEqual(renderReading(CANDIDATE_VERSION, s.input), {
      system: system?.text,
      user: user?.text,
    })
  })

  it('提示词写明的两行行首与检查的标签一致', () => {
    for (const s of samples) {
      const { definition } = resolveReading(CANDIDATE_VERSION, s.input)
      const labels = OUTLOOK_LABELS[s.input.locale] as { smooth: string; careful: string }
      assert.ok(definition.prompt.system.includes(`"${labels.smooth}:"`), s.id)
      assert.ok(definition.prompt.system.includes(`"${labels.careful}:"`), s.id)
    }
  })
})

describe('检查', () => {
  it('合格报告通过全部 error 级检查', async () => {
    for (const s of samples)
      assert.deepEqual(failedErrors(await runAll(s.id, goodReport(s.id))), [], s.id)
  })

  it('逐月标题与数据不符（多一个旁注、少一节）即不通过', async () => {
    const id = 'annual-west-en-01'
    const first = dataOf(id).months[0] as Month
    const noted = goodReport(id).replace(
      `### ${first.heading}`,
      `### ${first.heading} (fresh start)`,
    )
    assert.deepEqual(await failedIds(id, noted), ['monthStructure'])
    const last = dataOf(id).months[11] as Month
    const missing = goodReport(id).replace(`### ${last.heading}\n\n${FILLER.en}`, '')
    assert.ok((await failedIds(id, missing)).includes('monthStructure'))
  })

  it('顺畅月、谨慎月只能从 outlook 标记中各选两到三个', async () => {
    const id = 'annual-west-en-01'
    const months = dataOf(id).months
    const neutral = months.findIndex((m) => !SMOOTH_TAGS.has(m.outlook)) + 1
    const smooth = months.flatMap((m, i) => (SMOOTH_TAGS.has(m.outlook) ? [i + 1] : []))
    const wrong = goodReport(id, outlookLines(id, { smooth: [smooth[0] as number, neutral] }))
    assert.deepEqual(await failedIds(id, wrong), ['monthOutlook'])
    const careful = months.flatMap((m, i) => (CAREFUL_TAGS.has(m.outlook) ? [i + 1] : []))
    assert.ok(careful.length >= 4)
    const four = goodReport(id, outlookLines(id, { careful: careful.slice(0, 4) }))
    assert.deepEqual(await failedIds(id, four), ['monthOutlook'])
  })

  it('个人月配错、主数写成数字根即不通过', async () => {
    const id = 'annual-west-en-01'
    const data = dataOf(id)
    const wrongMonth = goodReport(
      id,
      undefined,
      ` January (Personal Month ${(data.months[0]?.personalMonth.value ?? 0) + 1}) opens the year.`,
    )
    assert.deepEqual(await failedIds(id, wrongMonth), ['personalNumbers'])
    // 样例的个人年是主数 22，写成 4 即错
    assert.equal(data.personalYear.value, 22)
    const root = goodReport(id, undefined, ' Your Personal Year 4 asks for patience.')
    assert.deepEqual(await failedIds(id, root), ['personalNumbers', 'masterNumbers'])
    const es = goodReport('annual-west-es-01', undefined, ' Tu año personal 22 pide constancia.')
    assert.deepEqual(failedErrors(await runAll('annual-west-es-01', es)), [])
  })

  it('行运：星座、宫位与数据一致；只有生日时不写宫位', async () => {
    const timed = 'annual-west-en-01'
    const ok = goodReport(timed, undefined, ' Saturn in Aries crosses your 10th house this year.')
    assert.deepEqual(failedErrors(await runAll(timed, ok)), [])
    const sign = goodReport(timed, undefined, ' Saturn in Taurus asks for steadiness.')
    assert.deepEqual(await failedIds(timed, sign), ['transits'])
    const house = goodReport(timed, undefined, ' Saturn moves through your 4th house.')
    assert.deepEqual(await failedIds(timed, house), ['transits'])
    const bare = 'annual-west-es-02'
    const anyHouse = goodReport(bare, undefined, ' Saturno en Aries recorre la casa 10.')
    assert.deepEqual(await failedIds(bare, anyHouse), ['transits'])
  })

  it('水逆窗口逐项核对：漏一个窗口、终点、星座或宫位即不通过', async () => {
    for (const id of ['annual-west-en-01', 'annual-west-es-01', 'annual-west-en-02']) {
      const windows = dataOf(id).mercuryRetrogrades
      assert.equal(windows.length, 3, id)
      // 漏掉任意一个窗口
      for (let i = 0; i < windows.length; i++) {
        const missing = goodReport(id, undefined, '', windowsParagraph(id, i))
        assert.deepEqual(await failedIds(id, missing), ['retrogradeWindows'], `${id} #${i}`)
      }
    }
    const id = 'annual-west-en-01'
    const [first] = dataOf(id).mercuryRetrogrades
    const full = windowsParagraph(id)
    const cut = (from: string, to: string) => goodReport(id, undefined, '', full.replace(from, to))
    // 终点、星座、宫位各缺一项
    assert.deepEqual(await failedIds(id, cut(`to ${first?.to}`, 'to later')), ['retrogradeWindows'])
    assert.deepEqual(await failedIds(id, cut(` and ${first?.signs[1]}`, '')), ['retrogradeWindows'])
    assert.deepEqual(await failedIds(id, cut(`, in your ${first?.houses?.[0]}`, '')), [
      'retrogradeWindows',
    ])
    // 只有生日：没有宫位也通过
    assert.deepEqual(
      failedErrors(await runAll('annual-west-es-02', goodReport('annual-west-es-02'))),
      [],
    )
  })

  it('不混入东方体系；声明表述与禁用词', async () => {
    const id = 'annual-west-en-02'
    const east = goodReport(id, undefined, ' In Chinese astrology this is a Fire Goat year.')
    assert.deepEqual(await failedIds(id, east), ['westOnly'])
    const guarantee = goodReport(id, undefined, ' This is not a guarantee.')
    assert.deepEqual(await failedIds(id, guarantee), ['wording'])
    const ia = goodReport('annual-west-es-02', undefined, ' Esta lectura no es entretenimiento.')
    assert.ok((await failedIds('annual-west-es-02', ia)).includes('wording'))
  })

  it('v2 数据：个人数给出照抄写法，水逆行带完整起止，窗口给出全部宫位', () => {
    type V2 = {
      personalYear: { name: string; rootName?: string }
      months: { personalMonth: { name: string }; mercuryRetrograde: string }[]
      mercuryRetrogrades: { from: string; to: string; window: string; houses: string[] | null }[]
    }
    const v2 = (id: string) =>
      resolveReading(CANDIDATE_VERSION, sample(id).input).recomputed.result as unknown as V2
    const en = v2('annual-west-en-01')
    assert.equal(en.personalYear.name, 'Personal Year 22')
    assert.equal(en.personalYear.rootName, 'its root, 4')
    const june = en.months[5]
    const window = en.mercuryRetrogrades.find((w) => june?.mercuryRetrograde.includes(w.window))
    assert.ok(window, june?.mercuryRetrograde)
    assert.equal(window.window, `from ${window.from} to ${window.to}`)
    assert.ok(!/-day/.test(june?.mercuryRetrograde ?? ''))
    const es = v2('annual-west-es-01')
    assert.equal(es.personalYear.name, 'año personal 22')
    assert.equal(es.personalYear.rootName, 'su raíz, el 4')
    for (const id of ['annual-west-en-01', 'annual-west-es-01']) {
      // 数据档不同（v1 只给首尾宫），检查只读两档共有的字段
      const v1 = dataOf(id)
      v2(id).mercuryRetrogrades.forEach((w, i) => {
        const houses = v1.mercuryRetrogrades[i]?.houses ?? []
        assert.equal(w.houses?.[0], houses[0], id)
        assert.equal(w.houses?.at(-1), houses.at(-1), id)
      })
    }
  })

  it('主数年：个人年数写成根数或「主数/根数」即不通过，其他数字短语不算', async () => {
    const id = 'annual-west-en-01'
    for (const extra of [
      ' Inside the Personal Year 22/4, plans take shape.',
      ' The 22/4 year builds.',
      ' July (Personal Month 11) is Personal Month 11/2 in older books.',
    ])
      assert.deepEqual(
        await failedIds(id, goodReport(id, undefined, extra)),
        ['masterNumbers'],
        extra,
      )
    for (const extra of [
      ' Personal Year 22 builds on its root, 4.',
      ' Personal Year 22 supports a 4-year plan.',
      ' Traditionally, a 4 year is about foundations.',
    ])
      assert.deepEqual(failedErrors(await runAll(id, goodReport(id, undefined, extra))), [], extra)
    const es = 'annual-west-es-01'
    const root = goodReport(es, undefined, ' El año personal 22/4 pide constancia.')
    assert.deepEqual(await failedIds(es, root), ['masterNumbers'])
    const plan = goodReport(es, undefined, ' Tu año personal 22 sostiene un plan de 4 años.')
    assert.deepEqual(failedErrors(await runAll(es, plan)), [])
  })

  // 拼出的合格报告很短，通用的 length 提示总会出现，不计入
  const warned = async (id: string, output: string) =>
    (await runAll(id, output))
      .filter((c) => !c.pass && c.severity === 'warn' && c.id !== 'length')
      .map((c) => c.id)

  it('水逆只写起点、写成整段天数：warn', async () => {
    const id = 'annual-west-en-01'
    const [, second] = dataOf(id).mercuryRetrogrades
    const start = goodReport(
      id,
      undefined,
      ` Double-check paperwork during the Mercury retrograde in ${second?.from}.`,
    )
    assert.deepEqual(await warned(id, start), ['retrogradeEnds'])
    // 不在水逆语境的同一时间说法（六月的木星描述）不算
    const jupiter = goodReport(
      id,
      undefined,
      ` Jupiter in Leo keeps income steady in ${second?.from}.`,
    )
    assert.deepEqual(await warned(id, jupiter), [])
    const both = goodReport(
      id,
      undefined,
      ` Double-check paperwork from ${second?.from} to ${second?.to}.`,
    )
    assert.deepEqual(await warned(id, both), [])
    const length = goodReport(id, undefined, ' This month overlaps a 21-day Mercury retrograde.')
    assert.deepEqual(await warned(id, length), ['retrogradeEnds'])
  })

  it('一段星座跨两宫只写其一：warn', async () => {
    const id = 'annual-west-es-01'
    type Planets = { planet: string; signs: { sign: string; houses: string[] | null }[] }[]
    const planets = (
      resolveReading(V1_VERSION, sample(id).input).recomputed.result as unknown as {
        slowPlanets: Planets
      }
    ).slowPlanets
    const planet = planets.find((p) => p.signs.some((s) => (s.houses?.length ?? 0) >= 2))
    const segment = planet?.signs.find((s) => (s.houses?.length ?? 0) >= 2)
    assert.ok(planet && segment, 'sample has a sign segment across two houses')
    const [first = '', second = ''] = (segment.houses ?? []).map((h) => h.match(/\d+/)?.[0])
    const partial = ` ${planet.planet} pasa al signo de ${segment.sign} y la casa ${second} desde finales de julio.`
    assert.deepEqual(await warned(id, goodReport(id, undefined, partial)), ['houseSpan'])
    const full = ` ${planet.planet} pasa a ${segment.sign}, primero por la casa ${first} y luego por la casa ${second}.`
    assert.deepEqual(await warned(id, goodReport(id, undefined, full)), [])
    // 个人月数不算宫位：「casa 2 … (mes personal 3)」仍漏了 3 宫
    const month = ` ${planet.planet} pasa a ${segment.sign} y la casa ${first} en agosto (mes personal ${second}).`
    assert.deepEqual(await warned(id, goodReport(id, undefined, month)), ['houseSpan'])
    // en：序数词与数字都认
    const en = 'annual-west-en-01'
    const words = ` Jupiter moves into ${segment.sign} through the second and ${second}rd houses.`
    assert.deepEqual(await warned(en, goodReport(en, undefined, words)), [])
    const only = ` Jupiter moves into ${segment.sign} through your ${second}rd house.`
    assert.deepEqual(await warned(en, goodReport(en, undefined, only)), ['houseSpan'])
  })

  it('逐月小节用分号：warn', async () => {
    const id = 'annual-west-en-01'
    const semi = goodReport(id).replace(
      `### ${dataOf(id).months[2]?.heading}\n\n${FILLER.en}`,
      `### ${dataOf(id).months[2]?.heading}\n\n${(FILLER.en as string).replace('. It points', '; it points')}`,
    )
    assert.notEqual(semi, goodReport(id))
    assert.deepEqual(await warned(id, semi), ['monthSentences'])
  })

  it('缩写「p. ej.」不算句末：五句的小节不告警', async () => {
    const id = 'annual-west-es-01'
    const heading = dataOf(id).months[0]?.heading
    const five = goodReport(id).replace(
      `### ${heading}\n\n${FILLER.es}`,
      `### ${heading}\n\n${FILLER.es} Conviene cerrar pendientes, p. ej. el correo atrasado. Un paso basta.`,
    )
    assert.notEqual(five, goodReport(id))
    assert.deepEqual(await warned(id, five), [])
  })
})
