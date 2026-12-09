import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { SiteId } from '@xuanxue/config'
import { type Plugin, runnerImport } from 'vite'
import { compatSeoPages } from '../src/features/east-content/compat/seo-pages.ts'
import { yearlySeoPages } from '../src/features/east-content/yearly/seo-pages.ts'
import { zodiacSeoPages } from '../src/features/east-content/zodiac/seo-pages.ts'
import { zodiacPairSeoPages } from '../src/features/east-content/zodiac-pair/seo-pages.ts'
import { tarotFeelingsSeoPages } from '../src/features/east-en/seo-pages.ts'
import { EAST_ENGLISH_COPY } from '../src/features/marketing/east-english/content.ts'
import { EAST_ENGLISH_OG_IMAGE } from '../src/features/marketing/east-english/head.ts'
import { homeTagline } from '../src/features/seo/home-copy.ts'
import { assertSeoPages } from '../src/features/seo/linking.ts'
import { ogImagePath, ogSiteDir, pageSite, type SeoPage } from '../src/features/seo/metadata.ts'
import { withoutNoindexAlternates } from '../src/features/seo/noindex-families.ts'
import { type OgSampleChart, ogSampleChart } from '../src/features/seo/og-sample/pages.ts'
import { ogImageTitle } from '../src/features/seo/og-title.ts'
import { publicPages } from '../src/features/seo/pages.ts'
import { defaultShareCardLayout } from '../src/features/share-cards/layout.tsx'
import { defaultShareCardSite, resolveShareCardSite } from '../src/features/share-cards/site.ts'
import { resolveShareCardTheme } from '../src/features/share-cards/theme.ts'
import { EAST_ENGLISH_LOCALE, EAST_ENGLISH_PATH } from '../src/features/site/site.ts'
import { withContentYear } from '../src/features/tools/build-date.ts'
import { numerologySeoPages } from '../src/features/tools/numerology/routes.ts'
import {
  tarotLocalizedSeoPages,
  tarotMeaningSeoPages,
} from '../src/features/tools/tarot/meaning-routes.ts'
import { angelSeoPages } from '../src/features/west-content/angel-numbers/seo-pages.ts'
import { PERSONAL_YEAR_PATHS } from '../src/features/west-content/personal-year/paths.ts'
import { westernZodiacSeoPages } from '../src/features/west-content/zodiac/seo-pages.ts'
import { createNodeShareCardRenderer } from '../src/node/share-card-renderer.ts'
import { templateConfig } from '../src/server/template-config.ts'
import { brandChartColors } from './brand-tokens.ts'

const root = new URL('..', import.meta.url)
// 与运行时分享卡片共用字体目录与渲染核心；构建期逐页串行渲染，不触及并发上限。
const renderer = createNodeShareCardRenderer(
  fileURLToPath(new URL('../public/fonts/share-card', import.meta.url)),
)

/**
 * 分享图的页面清单（与站点地图同一份 publicPages，补上标题取内容集合的页面）。`buildDate` 与页面注入的构建日期相同
 * （vite.config.ts 经 scripts/build-date.ts 取得），personal year 计算器标题里的年份按它生成。
 */
export function ogImagePages(buildDate: string) {
  // content-collections 输出是 JSON 数组的默认导出；每次读取避免 dev 热更新沿用 ESM 缓存。
  const read = <T>(name: string): T =>
    JSON.parse(
      readFileSync(new URL(`.content-collections/generated/${name}.js`, root), 'utf8')
        .replace(/^\s*export default\s*/, '')
        .trim()
        .replace(/;$/, ''),
    ) as T
  type Content = Parameters<typeof publicPages>[0]
  // personal year 计算器的 <title> 取内容集合（年份按构建期生成），注册表里只有主词；分享图与 <title> 用同一句
  const personalYear = new Map(
    read<{ locale: string; key: string; title: string; og_title?: string }[]>('allPersonalYears')
      .filter((entry) => entry.key === 'index')
      .map((entry) => [
        `${entry.locale}:${PERSONAL_YEAR_PATHS[entry.locale as keyof typeof PERSONAL_YEAR_PATHS]}`,
        {
          title: withContentYear(entry.title, buildDate),
          ogTitle: entry.og_title && withContentYear(entry.og_title, buildDate),
        },
      ]),
  )
  const list = publicPages({
    posts: read<Content['posts']>('allPosts'),
    legal: read<Content['legal']>('allLegalPages'),
    docs: read<Content['docs']>('allDocs'),
    toolPages: [
      ...numerologySeoPages(read<Parameters<typeof numerologySeoPages>[0]>('allNumerologies')),
      // 与 pages.server.ts 相同：hreflang 不指向已设为 noindex 的语言版本
      ...tarotMeaningSeoPages(read<Parameters<typeof tarotMeaningSeoPages>[0]>('allTarots')).map(
        (page) => withoutNoindexAlternates(page, pageSite(page)),
      ),
      ...tarotLocalizedSeoPages(),
      // 东方站根路径英文的 as feelings 牌页（5b）
      ...tarotFeelingsSeoPages(
        read<Parameters<typeof tarotFeelingsSeoPages>[0]>('allTarotFeelings'),
      ),
      ...zodiacSeoPages(read<Parameters<typeof zodiacSeoPages>[0]>('allZodiacs')),
      ...westernZodiacSeoPages(
        read<Parameters<typeof westernZodiacSeoPages>[0]>('allWesternZodiacs'),
      ),
      // 与 pages.server.ts 相同：年度生肖与合盘页的标题取内容集合
      ...yearlySeoPages(read<Parameters<typeof yearlySeoPages>[0]>('allYearlies')),
      ...compatSeoPages(read<Parameters<typeof compatSeoPages>[0]>('allCompats')),
      ...zodiacPairSeoPages(read<Parameters<typeof zodiacPairSeoPages>[0]>('allZodiacPairs')),
      ...angelSeoPages(read<Parameters<typeof angelSeoPages>[0]>('allAngelNumbers')),
    ],
    guides: read<NonNullable<Content['guides']>>('allGuides'),
  })
  return list.map((page) => {
    const titles = personalYear.get(`${page.locale}:${page.path}`)
    return titles ? { ...page, ...titles } : page
  })
}

/**
 * 设计稿 `default` 变体。站点按 app.url 的域名与页面的 locale / pathname 解析
 * （features/share-cards/share-cards.sites.ts：东方站语言用东方站品牌、域名与配色；
 * 构建期没有请求 host，静态图按路径输出，各站点共用同一路径的图片）。
 */
export function renderOgImage(
  title: string,
  page: { locale?: string; path?: string } = {},
): Promise<Uint8Array> {
  const { site, themeOverride } = resolveShareCardSite({
    host: defaultShareCardSite().host,
    locale: page.locale,
    pathname: page.path,
  })
  return renderer.render(
    defaultShareCardLayout(title, resolveShareCardTheme('light', themeOverride), site),
  )
}

type OgSampleModule = typeof import('../src/features/seo/og-sample/render.tsx')
let sampleModule: Promise<OgSampleModule> | undefined

/**
 * 样例模板依赖图形组件与 Paraglide 文案；src/paraglide 由 i18n 插件在构建开始时生成，vite 配置加载时可能还不存在，
 * 因此首次使用时才经 vite 的 runnerImport 加载（独立配置，不再读取 vite.config.ts）。
 */
function loadSampleModule(): Promise<OgSampleModule> {
  sampleModule ??= runnerImport<OgSampleModule>(
    fileURLToPath(new URL('../src/features/seo/og-sample/render.tsx', import.meta.url)),
    { configFile: false, logLevel: 'error' },
  )
    .then((result) => result.module)
    .catch((error: unknown) => {
      sampleModule = undefined
      throw error
    })
  return sampleModule
}

/**
 * 登记页面（首页、八字 / 紫微 / 命盤查詢 / 만세력、Life Path、数字图表）的样例 OG 图（openspec
 * redesign-home-chart-visuals design D6）：标题、站名、虚构样例命盘图形与「示例」角标。
 * 颜色取自 brand.css（两站均取默认主题：浅色），品牌、域名与副标题与默认分享图同一来源。
 */
export async function renderSampleOgImage(
  title: string,
  page: { locale: string; path: string },
  chart: OgSampleChart,
  siteId: SiteId,
): Promise<Uint8Array> {
  const { site } = resolveShareCardSite({
    host: defaultShareCardSite().host,
    locale: page.locale,
    pathname: page.path,
  })
  const tagline = site.tagline ?? homeTagline(page.locale)
  const { ogSampleElement } = await loadSampleModule()
  return renderer.render(
    ogSampleElement({
      chart,
      locale: page.locale as Parameters<OgSampleModule['ogSampleElement']>[0]['locale'],
      title,
      meta: `${site.brand.name} · ${tagline}`,
      brand: site.brand,
      host: site.host,
      colors: brandChartColors(siteId === 'east' ? 'east-light' : 'west-light'),
    }),
  )
}

/** 分享图上实际使用的标题：页面另给的短标题，否则取 Title 冒号前的部分 */
export function pageOgTitle(page: { title: string; ogTitle?: string | undefined }): string {
  return page.ogTitle ?? ogImageTitle(page.title)
}

/**
 * 分享图渲染时用的页面上下文。东方站根路径英文（5b）：站点按预渲染文件命名空间 `/en/…` 识别为东方站；
 * 与 ogImagePath 同按 pageSite 判断，图上的站名与文件所在的站点目录一致（ogImageFiles 校验）。
 */
function ogRenderTarget<P extends Pick<SeoPage, 'locale' | 'path' | 'site'>>(page: P): P {
  return pageSite(page) === 'east' && page.locale === EAST_ENGLISH_LOCALE
    ? { ...page, path: `${EAST_ENGLISH_PATH}${page.path === '/' ? '' : page.path}` }
    : page
}

/** 分享图上印的域名（站点解析与 renderOgImage / renderSampleOgImage 相同） */
function renderedHost(page: { locale?: string | undefined; path?: string | undefined }): string {
  return resolveShareCardSite({
    host: defaultShareCardSite().host,
    locale: page.locale,
    pathname: page.path,
  }).site.host
}

/** 公开页面的分享图：登记页面用样例模板，其余沿用默认版式 */
export function renderPageOgImage(
  page: Pick<SeoPage, 'locale' | 'path' | 'title' | 'ogTitle' | 'site'>,
) {
  const title = pageOgTitle(page)
  const chart = ogSampleChart(page)
  const target = ogRenderTarget(page)
  return chart
    ? renderSampleOgImage(title, target, chart, pageSite(page))
    : renderOgImage(title, target)
}

/** 东方站英文入口页（D5）：语言 en 归西方站，站点解析按路径识别为东方站 */
const EAST_ENGLISH_ENTRY_TARGET = { locale: EAST_ENGLISH_LOCALE, path: EAST_ENGLISH_PATH }

function renderEastEnglishOgImage(): Promise<Uint8Array> {
  return renderOgImage(EAST_ENGLISH_COPY.title, EAST_ENGLISH_ENTRY_TARGET)
}

export interface OgImageFile {
  /** 输出文件名（已解码、不带开头斜杠） */
  readonly fileName: string
  readonly site: SiteId
  readonly page?: SeoPage
}

/**
 * 分享图输出清单：每页一张，地址由 ogImagePath 按所属站点分目录。两站共用静态资源目录，
 * 同一文件名出现两次（后写的覆盖先写的）或文件不在所属站点目录下即中止构建。
 */
export function ogImageFiles(
  pages: readonly SeoPage[],
  extra: readonly {
    readonly path: string
    readonly site: SiteId
    /** 渲染时的语言与路径，用于核对图上印的站点 */
    readonly target: { readonly locale: string; readonly path: string }
  }[] = [],
): OgImageFile[] {
  const files: OgImageFile[] = [
    ...pages.map((page) => ({
      path: ogImagePath(page),
      site: pageSite(page),
      target: ogRenderTarget(page),
      page,
    })),
    ...extra,
  ].map(({ path, site, target, ...rest }) => {
    if (!path.startsWith(`${ogSiteDir(site)}/`))
      throw new Error(
        `分享图 ${path} 属于 ${site} 站，却不在 ${ogSiteDir(site)}/ 下：分享图地址一律用 seo/metadata.ts 的 ogImagePath（或 ogSiteDir 拼出本站目录），不要手写 /og/ 路径。`,
      )
    const host = templateConfig.sites[site].hosts[0]
    const printed = renderedHost(target)
    if (host && printed !== host)
      throw new Error(
        `分享图 ${path} 放在 ${site} 站目录，图上却会印 ${printed}：渲染站点与 pageSite 不一致。` +
          '检查 renderPageOgImage 的 ogRenderTarget 与 share-cards/share-cards.sites.ts 的站点识别是否对这一页给出同一个站点。',
      )
    return { fileName: decodeURIComponent(path.slice(1)), site, ...rest }
  })
  const seen = new Map<string, OgImageFile>()
  for (const file of files) {
    const first = seen.get(file.fileName)
    if (first) {
      const describe = (entry: OgImageFile) =>
        entry.page ? `${entry.site} 站 ${entry.page.locale} ${entry.page.path}` : `${entry.site} 站`
      throw new Error(
        `分享图 /${file.fileName} 被写了两次（${describe(first)}；${describe(file)}），后写的会覆盖先写的。` +
          '同一站点同一语言同一路径只能登记一个页面；另一站点的同路径页面要在 SeoPage 上写明 site，ogImagePath 会把它放进该站目录。',
      )
    }
    seen.set(file.fileName, file)
  }
  return files
}

/** WASM 与完整字体只在 Node 构建阶段使用，PNG 作为客户端静态资源输出。 */
export function ogImages({ buildDate }: { readonly buildDate: string }): Plugin {
  return {
    name: 'saas:og-images',
    enforce: 'pre',
    applyToEnvironment: (environment) => environment.name === 'client',
    async generateBundle() {
      const list = ogImagePages(buildDate)
      // 页面层级与主词的静态校验（openspec seo-internal-linking 1.5）：两种构建目标都经过这里，失败时中止构建
      try {
        assertSeoPages(list, (message) => this.warn(message))
      } catch (error) {
        this.error(error instanceof Error ? error.message : String(error))
      }
      const eastEnglishEntry = templateConfig.marketing.enabled && templateConfig.i18n.enabled
      let files: OgImageFile[] = []
      try {
        files = ogImageFiles(
          list,
          eastEnglishEntry
            ? [{ path: EAST_ENGLISH_OG_IMAGE, site: 'east', target: EAST_ENGLISH_ENTRY_TARGET }]
            : [],
        )
      } catch (error) {
        this.error(error instanceof Error ? error.message : String(error))
      }
      for (const file of files) {
        this.emitFile({
          type: 'asset',
          fileName: file.fileName,
          source: file.page ? await renderPageOgImage(file.page) : await renderEastEnglishOgImage(),
        })
      }
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source:
          '/og/*\n  Cache-Control: public, max-age=86400\n  X-Robots-Tag: noindex\n  X-Content-Type-Options: nosniff\n' +
          // 分享卡片字体：文件名不变但内容稳定，长期缓存；不被索引
          '/fonts/share-card/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Robots-Tag: noindex\n  X-Content-Type-Options: nosniff\n' +
          // 出生地切片：路径带数据版本（/geo/places/v<N>/），重新生成时升版本，故可长期缓存
          '/geo/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Robots-Tag: noindex\n  X-Content-Type-Options: nosniff\n',
      })
    },
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const raw = new URL(request.url ?? '/', 'http://localhost').pathname
        if (!raw.startsWith('/og/')) return next()
        try {
          // 中文 / 韩文路径的分享图（如 /og/zh-hant/八字排盤.png）在请求中是百分号编码
          const path = decodeURIComponent(raw)
          if (path === EAST_ENGLISH_OG_IMAGE) {
            response.setHeader('Content-Type', 'image/png')
            response.end(await renderEastEnglishOgImage())
            return
          }
          const page = ogImagePages(buildDate).find((page) => ogImagePath(page) === path)
          if (!page) {
            response.statusCode = 404
            response.end('Not Found')
            return
          }
          response.setHeader('Content-Type', 'image/png')
          response.end(await renderPageOgImage(page))
        } catch (error) {
          next(error)
        }
      })
    },
  }
}
