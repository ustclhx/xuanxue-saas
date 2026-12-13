import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router'
import { ContentHead, ContentPage, linkPhrases } from '../features/marketing/content-page.tsx'
import type { FaqSection } from '../features/marketing/faq.ts'
import { MarketingShell } from '../features/marketing/marketing-shell.tsx'
import { originFromMatches, pageHead, staticPage } from '../features/seo/metadata.ts'
import { eastEnglishRouteData } from '../features/site/site.functions.ts'
import { ToolFaq } from '../features/tools/faq.tsx'
import { faqPageData } from '../features/tools/numerology/seo.ts'
import { m } from '../paraglide/messages.js'
import { getLocale, localizeHref } from '../paraglide/runtime.js'

// 常见问题汇总页（product-improve-ai-content 4.7）：纯静态文案，构建期预渲染，不读数据库；
// 页面与 FAQPage 结构化数据共用 faqSections，保证问答与可见内容一致。
// 东方站英文问答中的链接（按需加载，不进入口包）
const EastEnFaqAnswer = lazyRouteComponent(
  () => import('../features/east-en/links.tsx'),
  'EastEnText',
)

// 东方站根路径英文（openspec add-locales-eu-ja 5b）：同一地址按站点渲染，东方站英文的问答按需加载
async function eastEnglish(root: Promise<{ readonly loaderData?: unknown }>) {
  const data = await eastEnglishRouteData(root)
  if (!data) return null
  await EastEnFaqAnswer.preload?.()
  return data.eastEnFaqPage()
}

export const Route = createFileRoute('/faq')({
  // 问答的文案涉及多个工具，只在进入 FAQ 时加载。页面和结构化数据使用同一批问答。
  loader: async ({ parentMatchPromise }) => {
    const eastEn = await eastEnglish(parentMatchPromise)
    if (eastEn) {
      const { sections, ...page } = eastEn
      return { eastEn: page, sections }
    }
    const { faqSections } = await import('../features/marketing/faq.ts')
    return { eastEn: null, sections: faqSections(getLocale()) }
  },
  head: ({ matches, loaderData }) => {
    const locale = getLocale()
    const eastEn = loaderData?.eastEn ?? undefined
    return pageHead(eastEn?.page ?? staticPage('/faq', locale), originFromMatches(matches), [
      faqPageData(
        (loaderData?.sections ?? [])
          .flatMap((section) => section.items)
          .map((item) => ({
            question: item.question,
            // 东方站英文问答的 `[锚文本](目标键)` 在结构化数据中只留锚文本
            answer: item.answer.replace(/\[([^\]]+)\]\([a-z-]+\)/g, '$1'),
          })),
      ),
    ])
  },
  component: FaqPage,
})

/**
 * 页面上的分组：西班牙语把「账户」一问并入「隐私与计算方式」组（按本语言组织页面，design 决策 10）；
 * 问答与顺序不变，FAQPage 结构化数据仍与可见问答一致
 */
function pageSections(locale: string, sections: readonly FaqSection[]) {
  const account = sections.at(-1)
  const methods = sections.at(-2)
  if (locale !== 'es' || !account || !methods) return sections
  return [
    ...sections.slice(0, -2),
    { title: methods.title, items: [...methods.items, ...account.items] },
  ]
}

/**
 * 常见问题页（设计稿 warm-refresh/Faq.dc.html）：页头 + 各组问答。页尾不再单列一行链接，
 * 链接放进提到它们的答案里（退款政策、隐私政策）：只给答案里已有的名称加链接，不为放链接改写句子。
 * 可见答案与 FAQPage 结构化数据仍是同一份文字。
 */
function FaqPage() {
  const locale = getLocale()
  const { eastEn, sections } = Route.useLoaderData()
  const phrases = [
    { phrase: m.marketing_footer_refund(), href: localizeHref('/refund', { locale }) },
    { phrase: m.marketing_footer_privacy(), href: localizeHref('/privacy', { locale }) },
  ]
  // 每个目标页在本页只链接一次：取第一条提到它的答案
  const linked = new Set<string>()
  return (
    <MarketingShell>
      <ContentPage>
        {/* 英文页 H1 用标题主体，与页面标题共用主词（12-10 站点体检，增长官同意）；其他语言的标题本就以 H1 开头 */}
        <ContentHead
          title={
            eastEn?.h1 ??
            (locale === 'en' ? staticPage('/faq', locale).title : m.marketing_faq_title())
          }
        >
          {/* 导语中的空行分段（新语言按本语言习惯组织，不必与源语言逐段对应） */}
          {(eastEn?.intro ?? m.marketing_faq_page_intro()).split(/\n{2,}/).map((paragraph) => (
            <p key={paragraph} className="m-0 text-body text-ink-muted">
              {paragraph}
            </p>
          ))}
        </ContentHead>
        {pageSections(locale, sections).map((section) => (
          <ToolFaq
            key={section.title}
            title={section.title}
            items={section.items.map((item) => {
              const fresh = phrases.filter(
                ({ phrase, href }) => !linked.has(href) && item.answer.includes(phrase),
              )
              for (const { href } of fresh) linked.add(href)
              // 东方站英文的问答带 `[锚文本](目标键)` 链接（features/east-en/links.tsx）
              if (eastEn && /\]\(/.test(item.answer))
                return { question: item.question, answer: <EastEnFaqAnswer text={item.answer} /> }
              return { question: item.question, answer: linkPhrases(item.answer, fresh) }
            })}
          />
        ))}
      </ContentPage>
    </MarketingShell>
  )
}
