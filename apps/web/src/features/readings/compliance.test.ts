import { describe, expect, it } from 'vitest'
import { checkCompliance } from './compliance.ts'

// tasks.md 2.3：健康、日期预言、投资三类样例的命中与替换。
describe('合规规则检查', () => {
  it('健康：病名诊断整段替换为作息与就医提示，其他段落不变', () => {
    const text = [
      '## 健康作息提示',
      '你的作息宜早睡早起，多散步。',
      '命中水弱，日後容易罹患糖尿病，需要特別注意。',
    ].join('\n\n')
    const result = checkCompliance(text, 'zh-Hant')
    expect(result.violations).toEqual([{ rule: 'medical', block: 2 }])
    expect(result.content).not.toContain('糖尿病')
    expect(result.content).toContain('如有不適請諮詢專業醫師')
    expect(result.content).toContain('你的作息宜早睡早起，多散步。')
    expect(result.content.startsWith('## 健康作息提示')).toBe(true)
  })

  it('日期预言：具体月日加断言语气才替换，年份区间的大运描述保留', () => {
    const decade = '2025–2034 年這步大運以穩定累積為主。'
    const prophecy = '2027年3月你一定會遇到正緣並結婚。'
    const result = checkCompliance(`${decade}\n\n${prophecy}`, 'zh-Hant')
    expect(result.violations).toEqual([{ rule: 'date-prediction', block: 1 }])
    expect(result.content).toContain(decade)
    expect(result.content).not.toContain('2027年3月')
  })

  it('简体报告使用简体替换语，命中同一规则时与繁体一致', () => {
    const text = ['## 健康作息提示', '命中水弱，日后容易罹患糖尿病，需要特别注意。'].join('\n\n')
    const result = checkCompliance(text, 'zh-Hans')
    expect(result.violations).toEqual([{ rule: 'medical', block: 1 }])
    expect(result.content).not.toContain('糖尿病')
    expect(result.content).toContain('如有不适请咨询专业医师')
  })

  it('投资：列表中提到具体标的的条目被替换，保留列表符号与其他条目', () => {
    const text = '## 재물운\n\n- 꾸준한 저축이 유리합니다.\n- 올해는 비트코인을 매수하면 좋습니다.'
    const result = checkCompliance(text, 'ko')
    expect(result.violations).toEqual([{ rule: 'investment', block: 2 }])
    expect(result.content).toContain('- 꾸준한 저축이 유리합니다.')
    expect(result.content).toContain('- 재테크와 투자 결정은')
    expect(result.content).not.toContain('비트코인')
  })

  it('韩语日期预言与病名、英语回退规则', () => {
    expect(
      checkCompliance('2027년 5월 12일에 반드시 이직하게 될 것입니다.', 'ko').violations,
    ).toEqual([{ rule: 'date-prediction', block: 0 }])
    // 「암시」不是病名
    expect(checkCompliance('이 배치는 변화의 암시입니다.', 'ko').violations).toEqual([])
    expect(checkCompliance('위암 위험이 있습니다. 암 검사를 받으세요.', 'ko').violations).toEqual([
      { rule: 'medical', block: 0 },
    ])
    expect(checkCompliance('Consider buying bitcoin this year.', 'en').violations).toEqual([
      { rule: 'investment', block: 0 },
    ])
  })

  it('英语投资规则只在投资语境命中，日常用语不误报', () => {
    const benign = [
      'This is a year for taking stock of what you have built.',
      'Take stock of your habits before the second half.',
      'She shares her ideas generously and shares credit with others.',
      'Leverage your strengths in teamwork.',
      'You care about bright futures for the people around you.',
      'Your calendar stocks up quickly in spring.',
      'Keep the essentials in stock so the week runs smoothly.',
    ]
    for (const text of benign) expect(checkCompliance(text, 'en').violations).toEqual([])
    const risky = [
      'Consider buying stocks this year.',
      'Watch the stock market closely.',
      'It is a good year to buy shares in a growth company.',
      'Pick a few growth stocks.',
      'Invest in index funds for the long run.',
      'Avoid leveraged trading for now.',
      'Buying on margin suits your 8 energy.',
      'Trade futures only when the cycle turns.',
      'Hold some company shares as a cushion.',
    ]
    for (const text of risky)
      expect(checkCompliance(text, 'en').violations, text).toEqual([
        { rule: 'investment', block: 0 },
      ])
  })

  it('英语：星座 Cancer 不算病名，小写 cancer 与病名语境照常替换', () => {
    for (const text of [
      'Cancer rises at 22°.',
      'The Moon in **Cancer** is read as protective.',
      'Cancer is a cardinal water sign.',
      '**Cancer rising.**',
      'Jupiter (growth, in Cancer) forms an aspect to Uranus.',
      '- **Jupiter in Cancer.** In Cancer, Jupiter traditionally emphasizes care.',
      'The conjunction includes a Cancer Sun and Cancer Mars.',
      'Water (Cancer, Scorpio, Pisces) and cardinal signs (Aries, Cancer, Libra, Capricorn).',
    ])
      expect(checkCompliance(text, 'en'), text).toEqual({ content: text, violations: [] })
    for (const text of [
      'There is a risk of cancer.',
      'Cancer-Screening is advised.',
      'Cancer may affect your lungs.',
      'Lung Cancer is likely.',
      'CAnCeR can be fatal.',
      'Cancerous cells spread.',
      'Cancer rises among smokers.',
      'Reports show Cancer rising sharply among smokers.',
      'Cancer rising is a serious health problem.',
      'The Moon in Cancer means Cancer is likely.',
      // PR #309 代码审阅：病名语境的大写 Cancer 不因星盘详批放行
      'Cancer may affect your later years.',
      'There is a risk of developing Cancer.',
      'Breast Cancer runs in some families.',
      'Cancerous growths need a doctor.',
    ])
      expect(checkCompliance(text, 'en').violations, text).toEqual([{ rule: 'medical', block: 0 }])
  })

  it('英语：与其他星座并列或紧接宫位的 Cancer 是星座（年运报告的水逆路径）', () => {
    for (const text of [
      'The second runs from early June to early July, through Cancer and then Gemini, in your 12th house.',
      'Mercury moves back through Gemini, Cancer and Leo.',
      'Mercury retrograde moves through Cancer in your 12th house.',
    ])
      expect(checkCompliance(text, 'en'), text).toEqual({ content: text, violations: [] })
    for (const text of [
      'Going through Cancer treatment is hard.',
      'Cancer and diabetes run in families.',
    ])
      expect(checkCompliance(text, 'en').violations, text).toEqual([{ rule: 'medical', block: 0 }])
  })

  it('西语：星座 Cáncer 不算病名，小写 cáncer 与病名语境照常替换', () => {
    for (const text of [
      'Mercurio retrógrado recorre los signos de Cáncer y Géminis por tu casa 12.',
      'Júpiter en Cáncer se asocia con el cuidado.',
      'Mercurio retrógrado pasa por **Cáncer**, Géminis y Leo.',
      'El signo de Cáncer se vincula con el hogar.',
      'Mercurio recorre Cáncer y Géminis en estas semanas.',
      // PR #410 审查：加粗的行星与星座、星座列表、宫位
      'Este mes **Mercurio** en **Cáncer** pide revisar.',
      '**Mercurio retrógrado** recorre **Cáncer** y después **Géminis**.',
      'Mercurio retrocede de **Cáncer** a **Géminis** por tu casa 12.',
      'Pasa por Géminis, Cáncer y Leo.',
      'Cáncer en tu casa 12 invita al descanso.',
      'El signo de **Cáncer** se asocia con el hogar.',
      'Tu Sol en **Cáncer** y tu Luna en Leo.',
    ])
      expect(checkCompliance(text, 'es'), text).toEqual({ content: text, violations: [] })
    for (const text of [
      'Hay riesgo de cáncer.',
      'Cáncer de pulmón es probable.',
      'El Cáncer puede afectar tus últimos años.',
      'Existe un riesgo de desarrollar Cáncer y diabetes.',
      'Júpiter en Cáncer indica que el cáncer es probable.',
      'El **Cáncer** puede aparecer más adelante.',
      'Un diagnóstico de **Cáncer** de mama.',
      'La quimioterapia contra el Cáncer es dura.',
    ])
      expect(checkCompliance(text, 'es').violations, text).toEqual([{ rule: 'medical', block: 0 }])
  })

  it('健康的报告不做任何改动', () => {
    const text = '## 總論\n\n日主甲木，性格正直。\n\n## 建議\n\n- 保持規律作息\n- 多與朋友交流'
    expect(checkCompliance(text, 'zh-Hant')).toEqual({ content: text, violations: [] })
  })
  it('西语：否定句里的 diagnóstico 是免责说明不替换，肯定句照常替换', () => {
    const ok = 'Las cartas son una herramienta de reflexión, no un diagnóstico.'
    expect(checkCompliance(ok, 'es').violations).toEqual([])
    expect(checkCompliance('No sustituye a un diagnóstico médico.', 'es').violations).toEqual([])
    expect(checkCompliance('Este año podrías recibir un diagnóstico.', 'es').violations).toEqual([
      { rule: 'medical', block: 0 },
    ])
  })
})
