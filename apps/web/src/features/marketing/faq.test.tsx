import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { testLocale } from '../i18n/test-locales.ts'

const runtime = vi.hoisted(() => ({ locale: 'zh-Hant' }))
vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => runtime.locale }
})

import { m } from '../../paraglide/messages.js'
import { Route } from '../../routes/faq.tsx'
import { ToolFaq } from '../tools/faq.tsx'
import { faqSections } from './faq.ts'

const matches = [{ routeId: '__root__', loaderData: { appUrl: 'https://seo.example' } }]

async function headFor(locale: 'en' | 'zh-Hant' | 'zh-Hans' | 'ko') {
  runtime.locale = locale
  const head = Route.options.head
  if (!head) throw new Error('FAQ head is missing')
  const loader = Route.options.loader
  if (typeof loader !== 'function') throw new Error('FAQ loader is missing')
  const loaderData = await loader({
    parentMatchPromise: Promise.resolve(matches[0]),
  } as unknown as Parameters<typeof loader>[0])
  const result = await head({ matches, loaderData } as unknown as Parameters<typeof head>[0])
  if (!result) throw new Error('FAQ head is empty')
  return result
}

describe('FAQ 汇总页（4.7）', () => {
  it.each([
    ['zh-Hant', 'https://ganjiday.com/zh-hant/faq', '積分'],
    ['zh-Hans', 'https://ganjiday.com/zh-hans/faq', '积分'],
    ['ko', 'https://ganjiday.com/ko/faq', '크레딧'],
    ['en', 'https://arcanumber.com/faq', 'credits'],
  ] as const)('%s 输出本站 canonical、唯一标题与 FAQPage 结构化数据', async (locale, url, word) => {
    const head = await headFor(locale)
    expect(head.links).toContainEqual({ rel: 'canonical', href: url })
    const title = head.meta?.find((meta) => meta && 'title' in meta)?.title
    expect(title).toContain(word)
    const scripts = (head.scripts ?? []).map((script) => JSON.parse(String(script?.children)))
    const faq = scripts.find((data) => data['@type'] === 'FAQPage')
    const items = faqSections(testLocale(locale)).flatMap((section) => section.items)
    // 结构化数据与页面可见问答来自同一份数据
    expect(
      faq.mainEntity.map((q: { name: string; acceptedAnswer: { text: string } }) => [
        q.name,
        q.acceptedAnswer.text,
      ]),
    ).toEqual(items.map((item) => [item.question, item.answer]))
    const html = renderToString(
      faqSections(testLocale(locale)).map((section) => (
        <ToolFaq key={section.title} title={section.title} items={section.items} />
      )),
    )
    for (const item of items) expect(html).toContain(item.question)
  })

  it('汇集积分、退款、失败退回、隐私与计算方式，东方站不出现灵数问答', () => {
    const zh = faqSections(testLocale('zh-Hant')).flatMap((section) => section.items)
    const text = zh.map((item) => `${item.question}${item.answer}`).join('\n')
    for (const word of ['積分', '退款', '不扣積分', '瀏覽器', '紫微']) expect(text).toContain(word)
    expect(text).not.toMatch(/numerology|靈數/i)
    const en = faqSections('en')
      .flatMap((section) => section.items)
      .map((item) => `${item.question}${item.answer}`)
      .join('\n')
    for (const word of ['refund', 'credits', 'browser', 'life path'])
      expect(en).toMatch(new RegExp(word, 'i'))
    expect(en).not.toMatch(/八字|BaZi/)
  })

  it('说明每日积分规则与同一邮箱两站共享额度', () => {
    const text = (locale: 'en' | 'zh-Hant' | 'ko') =>
      faqSections(testLocale(locale))
        .flatMap((section) => section.items)
        .map((item) => `${item.question}${item.answer}`)
        .join('\n')
    expect(text('en')).toMatch(/Arcanumber and Ganjiday that use the same email share/)
    expect(text('zh-Hant')).toContain('每日積分')
    expect(text('ko')).toContain('일일 크레딧')
  })

  it('说明订阅积分不结转、如何取消与取消后保留到周期末', () => {
    const text = (locale: 'en' | 'zh-Hant' | 'zh-Hans' | 'ko') =>
      faqSections(testLocale(locale))
        .flatMap((section) => section.items)
        .map((item) => `${item.question}${item.answer}`)
        .join('\n')
    expect(text('en')).toMatch(/Do unused subscription credits roll over\?/)
    expect(text('en')).toMatch(/takes effect at the end of the current period/)
    expect(text('zh-Hant')).toContain('訂閱積分沒用完，可以滾存到下期嗎')
    expect(text('zh-Hant')).toContain('如何取消訂閱')
    expect(text('zh-Hans')).toContain('订阅积分没用完，能留到下一期吗')
    expect(text('ko')).toContain('구독은 어떻게 해지')
  })

  it('日语订阅积分问答按每个计费周期说明，不只讲月付', () => {
    const ja = faqSections(testLocale('ja'))
      .flatMap((section) => section.items)
      .find(
        (item) => item.question === m.pricing_faq_sub_rollover_q({}, { locale: testLocale('ja') }),
      )
    expect(ja?.question).toContain('定期購入')
    expect(ja?.answer).toContain('各期間の定期購入クレジット')
    expect(ja?.answer).toContain('24時間後に失効')
    expect(ja?.answer).toContain('期限の近いクレジットから先に')
    expect(ja?.answer).not.toContain('月額')
  })
})
