import { Link } from '@tanstack/react-router'
import { type SiteId, siteBrandName } from '@xuanxue/config'
import { cn } from '@xuanxue/ui'
import { PageWidth } from '@xuanxue/ui/project'
import { m } from '../../paraglide/messages.js'
import { getLocale } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { SiteLogo } from '../site/brand.tsx'
import { useSiteId } from '../site/context.tsx'
import { EAST_ENGLISH_LOCALE, siteNavLocale } from '../site/site.ts'
import { LanguageSetting, ThemeSetting } from '../theme/site-settings.tsx'
import { BUILD_DATE } from '../tools/build-date.ts'
import { TOOL_ROUTES, type ToolRoute } from '../tools/registry.ts'
import { toolHref } from '../tools/tool-href.ts'
import { blogHasPosts, site, useBlogLocales } from './site.ts'
import { SiteLink } from './site-link.tsx'

// 版权年份取构建日期：预渲染的旧 HTML 跨年后，浏览器首帧与服务端输出仍是同一年，不会触发水合不一致
const BUILD_YEAR = BUILD_DATE.slice(0, 4)

const footerLink =
  'inline-flex min-h-11 items-center py-2 text-body text-ink-muted no-underline hover:text-ink'

/**
 * 页脚两栏工具（openspec annual-report-2027 决策 6，增长官提案第二节第 3 条）：只放本站一级工具与年度页，
 * 按工具注册表的 id 与站点取路径和导航名；当前语言没有的条目跳过（如韩语没有紫微、繁中没有生肖配对）。
 * 不跨站、不放子页（月份、单个生肖等）。西方站年度报告页（`yearly-forecast`）排在第一栏的 personal year 之后。
 */
export const FOOTER_TOOL_GROUPS = {
  east: [
    {
      label: 'chart',
      ids: [
        'bazi',
        'yearly-tool',
        'ziwei',
        'saju-gunghap',
        'yearly-2027',
        'tojeong',
        'tai-sui-2027',
      ],
    },
    { label: 'more', ids: ['zodiac-pair', 'tarot-three-card', 'zodiac', 'tools-hub'] },
  ],
  west: [
    {
      label: 'tarot',
      ids: [
        'tarot-three-card',
        'tarot-daily',
        'tarot-yes-or-no',
        'life-path',
        'personal-year',
        'yearly-forecast',
        'angel-numbers',
        'numerology-calculator',
      ],
    },
    {
      label: 'astrology',
      ids: [
        'birth-chart',
        'rising-sign-calculator',
        'western-zodiac-compatibility',
        'moon-phase-today',
        'retrograde-calendar',
        'tools-hub',
      ],
    },
  ],
} as const satisfies Record<SiteId, readonly { label: string; ids: readonly string[] }[]>

/** 两站年度报告页的注册表 id：页脚里这两项带入口标记（docs/analytics.md「年度报告入口与示例」） */
const ANNUAL_TOOL_IDS: readonly string[] = ['yearly-tool', 'yearly-forecast']

type FooterGroupLabel = (typeof FOOTER_TOOL_GROUPS)[SiteId][number]['label']

const groupTitle: Record<FooterGroupLabel, () => string> = {
  chart: () => m.footer_group_chart(),
  more: () => m.footer_group_more(),
  tarot: () => m.footer_group_tarot(),
  astrology: () => m.footer_group_astrology(),
}

/** 某站某语言的页脚工具分组：每项为注册表中本站、本语言有路径与导航名的工具；分组为空时不出现 */
export function footerToolGroups(
  site: SiteId,
  locale: string,
  routes: readonly ToolRoute[] = TOOL_ROUTES,
): { label: FooterGroupLabel; tools: { id: string; path: string; title: string }[] }[] {
  return FOOTER_TOOL_GROUPS[site].flatMap(({ label, ids }) => {
    const tools = ids.flatMap((id) => {
      const route = routes.find((item) => item.id === id && item.site === site)
      const path = route?.paths[locale]
      const title = route?.titles[locale]
      return path && title ? [{ id, path, title }] : []
    })
    return tools.length > 0 ? [{ label, tools }] : []
  })
}

const groupHeading = 'm-0 pb-1 text-caption text-ink-subtle'

/**
 * 页脚（openspec refresh-visual-system-warm design.md D7、D9，设计稿 warm-refresh/Components*.dc.html）：
 * 顶部一条细线；品牌与一句标语；分类链接：两栏本站核心工具（FOOTER_TOOL_GROUPS）加一栏站点与法律
 * （定价、常见问题、博客、指南、文档与法律页，openspec annual-report-2027 决策 6）；设置行（主题、语言）；
 * 合规声明为 caption 小字；版权。分组标题为 caption 小字，手机上两栏工具并排、站点与法律在下一行。
 * 页脚链接（含设置行的语言链接）每站约 20 个，链接图检查的上限 footerLinksMax 在 template.config.ts 设为 25。
 * floatingEntry：右下角有悬浮 AI 入口时页脚底部多留空白（模板 0.3.0），本项目目前未开启该入口。
 * 手机端无论有无 Ask AI 都留 80px：页面还可能有其他右下悬浮按钮（如 SubjectChat 触发器），
 * 不能遮挡设置行与版权（模板 0.5.1 UI-03）。
 * data-site-footer 让根布局在本页隐藏页面末尾的同一设置行。
 * data-link-zone="nav"：链接图检查把页脚当作导航层，并只在此区域统计页脚链接数（模板 0.7.3 seo-internal-linking）。
 */
export function SiteFooter({
  floatingEntry = false,
  freeTools = false,
}: {
  floatingEntry?: boolean
  freeTools?: boolean
} = {}) {
  const siteId = useSiteId()
  const locale = getLocale()
  const brand = siteBrandName(templateConfig, siteId, locale)
  // 东方站英文入口页没有英文的定价与法律页：链接到本站默认语言（D5，不跨站）；
  // 东方站根路径英文（5b）发布后链接本站英文的常见问题与法律页，没有博客、指南与文档
  const navLocale = siteNavLocale(siteId, locale, templateConfig)
  const eastEnglish = siteId === 'east' && navLocale === EAST_ENGLISH_LOCALE
  const blogLocales = useBlogLocales()
  const blog = !eastEnglish && blogHasPosts(blogLocales, navLocale)
  const pricing = templateConfig.billing.enabled
  const toolGroups = footerToolGroups(siteId, navLocale)
  const link = (path: Parameters<typeof SiteLink>[0]['path'], label: string) => (
    <SiteLink path={path} locale={locale} navLocale={navLocale} className={footerLink}>
      {label}
    </SiteLink>
  )
  return (
    <footer
      data-site-footer
      data-link-zone="nav"
      className={cn(
        'border-line border-t bg-background pt-10 pb-24 sm:pt-12',
        floatingEntry ? 'md:pb-floating-stack' : 'md:pb-10',
      )}
    >
      <PageWidth className="flex flex-col gap-7">
        <div className="flex flex-col gap-5 md:flex-row md:justify-between md:gap-12">
          <div className="flex max-w-80 flex-col gap-2">
            <p className="m-0 flex items-center gap-2 font-heading text-ink text-subtitle">
              <SiteLogo site={siteId} />
              {brand}
            </p>
            <p className="m-0 text-caption text-ink-subtle">{m.common_site_tagline()}</p>
          </div>
          <nav
            aria-label={m.site_footer_nav()}
            className="grid grid-cols-2 content-start gap-x-4 gap-y-6 md:grid-cols-3 md:gap-x-10"
          >
            {toolGroups.map((group) => (
              <div key={group.label}>
                <p className={groupHeading}>{groupTitle[group.label]()}</p>
                <ul className="m-0 flex list-none flex-col p-0">
                  {group.tools.map((tool) => (
                    <li key={tool.id}>
                      <a
                        href={toolHref(tool.path, navLocale)}
                        data-annual-entry={ANNUAL_TOOL_IDS.includes(tool.id) ? 'footer' : undefined}
                        className={footerLink}
                      >
                        {tool.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {/* 手机上站点与法律在第二行占满两栏，长名称（如西语法律页）不必折行 */}
            <div className="col-span-2 md:col-span-1">
              <p className={groupHeading}>{m.footer_group_site()}</p>
              <ul className="m-0 flex list-none flex-col p-0">
                {pricing && <li>{link('/pricing', m.marketing_nav_pricing())}</li>}
                <li>{link('/faq', m.marketing_nav_faq())}</li>
                {blog && <li>{link('/blog', m.marketing_nav_blog())}</li>}
                {site.guides && !eastEnglish && (
                  <li>
                    <Link to="/guides" className={footerLink}>
                      {m.marketing_nav_guides()}
                    </Link>
                  </li>
                )}
                {site.docs && !eastEnglish && <li>{link('/docs', m.marketing_nav_docs())}</li>}
                <li>{link('/privacy', m.marketing_footer_privacy())}</li>
                <li>{link('/terms', m.marketing_footer_terms())}</li>
                <li>{link('/refund', m.marketing_footer_refund())}</li>
                <li>{link('/disclaimer', m.marketing_footer_disclaimer())}</li>
              </ul>
            </div>
          </nav>
        </div>
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 print:hidden">
          <ThemeSetting className="w-full md:w-auto md:justify-start" />
          <LanguageSetting className="w-full md:w-auto md:justify-start" />
        </div>
        {/* 不加 role="note"：页面正文里的合规声明才是 note，页脚这条是全站通用的小字 */}
        <p className="m-0 max-w-180 text-caption text-ink-subtle">
          {freeTools ? m.tools_disclaimer() : m.tools_ai_disclaimer()}
        </p>
        <p className="m-0 text-caption text-ink-subtle">
          <Copyright text={m.marketing_footer_copyright({ year: BUILD_YEAR, name: brand })} />
        </p>
      </PageWidth>
    </footer>
  )
}

/** 版权行：开头的 © 用拉丁字体（font-symbol），日文系统字体里这个符号偏小；文案不以 © 开头时原样输出 */
function Copyright({ text }: { text: string }) {
  if (!text.startsWith('©')) return text
  return (
    <>
      <span className="font-symbol">©</span>
      {text.slice(1)}
    </>
  )
}
