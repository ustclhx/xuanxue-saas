import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { supportEmail } from '@xuanxue/config'
import templateConfig from '../../../template.config.ts'
import { releaseState } from '../src/features/i18n/rollout.ts'
import { localePrefix } from '../src/features/i18n/url-prefix.ts'
import {
  BLOG_PUBLISHED,
  canonicalOrigin,
  MISSING_IN_OTHER_LOCALES,
  SCHEDULED_POST,
} from './blog-fixtures.ts'
import { seedBillingCatalog } from './fixtures.ts'

// 营销站（openspec add-marketing-i18n-seo tasks.md 3.1、3.3、3.4、3.5）：首页区块、博客、法律页与文档站，
// 默认语言与其他语言路径都可访问。数据库停止时的访问与草稿的生产构建检查见 PR 说明与 scripts/content.test.ts。
const { defaultLocale } = templateConfig.i18n
const otherLocales = templateConfig.i18n.locales.filter((locale) => locale !== defaultLocale)
const languages = [defaultLocale, ...otherLocales]
const EAST_TOOL_HOMES: readonly string[] = ['zh-Hant', 'zh-Hans', 'ko', 'ja']
// 博客按语言发布：有已发布文章的语言及样例见 blog-fixtures.ts 的显式清单，「博客清单与列表页一致」用例逐语言对照。
// 没有文章的语言 /blog 显示空状态并 noindex, follow（#130 空状态、#268 空列表 noindex）
const blogEmptyText = (lang: string): string =>
  JSON.parse(readFileSync(new URL(`../messages/${lang}/marketing.json`, import.meta.url), 'utf8'))
    .marketing_blog_empty

test('博客清单与列表页一致（blog-fixtures.ts）', async ({ page }) => {
  for (const lang of languages) {
    const prefix = lang === defaultLocale ? '' : localePrefix(lang)
    const posts = new Set<string>()
    const tags = new Set<string>()
    // 列表分页：从第一页开始，沿页面上的分页链接读完全部页
    const pending = [`${prefix}/blog`]
    const seen = new Set<string>()
    while (pending.length > 0) {
      const path = pending.shift() as string
      if (seen.has(path)) continue
      seen.add(path)
      expect((await page.goto(path))?.status(), path).toBe(200)
      for (const href of await page
        .locator(`main a[href^="${prefix}/blog/"]`)
        .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''))) {
        const rest = href.slice(`${prefix}/blog/`.length)
        if (rest.startsWith('tags/')) tags.add(rest.slice('tags/'.length))
        else if (rest.startsWith('page/')) pending.push(href)
        else posts.add(rest)
      }
    }
    const fixture = BLOG_PUBLISHED[lang]
    const hint = `content/blog 改动后，按 ${prefix}/blog 列表页实际显示的文章与标签更新 e2e/blog-fixtures.ts 的 BLOG_PUBLISHED（${lang}）`
    expect([...posts].sort(), hint).toEqual([...(fixture?.posts ?? [])].sort())
    expect([...tags].sort(), hint).toEqual([...(fixture?.tags ?? [])].sort())
    if (fixture) {
      // 写进清单的语言必须真有文章；没有文章的语言应从 BLOG_PUBLISHED 删除（按空列表检查）
      expect(
        fixture.posts.length,
        `${hint}：没有文章的语言不要写进 BLOG_PUBLISHED`,
      ).toBeGreaterThan(0)
      expect(fixture.posts, `${hint}：sample.post 须在 posts 中`).toContain(fixture.sample.post)
      // 标签可以为空（产品允许文章没有标签）：有标签时必须给出标签样例，没有标签时不得给出
      if (fixture.tags.length > 0)
        expect(fixture.tags, `${hint}：该语言有标签，sample.tag 须是其中之一`).toContain(
          fixture.sample.tag,
        )
      else expect(fixture.sample.tag, `${hint}：该语言没有标签，不要写 sample.tag`).toBeUndefined()
    }
    // 定时发布的文章在任何语言的列表里都不出现
    expect(posts.has(SCHEDULED_POST), `${lang} 列表出现了未到期的 ${SCHEDULED_POST}`).toBe(false)
  }
  // 定时发布样例的源文件仍在（不在任何列表里由上面逐语言确认）：删掉它后「未到期文章 404」只是在访问不存在的地址，
  // 断言会悄悄失去意义，这里报错提示同步更新 SCHEDULED_POST 与相关用例
  expect(
    existsSync(new URL(`../content/blog/${defaultLocale}/${SCHEDULED_POST}.mdx`, import.meta.url)),
    `content/blog/${defaultLocale}/${SCHEDULED_POST}.mdx 不存在：更新 blog-fixtures.ts 的 SCHEDULED_POST`,
  ).toBe(true)
  // 空列表语言的 404 样例确实存在于默认语言
  const defaults = BLOG_PUBLISHED[defaultLocale]
  expect(defaults?.posts, 'MISSING_IN_OTHER_LOCALES.post 须是默认语言已发布的文章').toContain(
    MISSING_IN_OTHER_LOCALES.post,
  )
  if ((defaults?.tags.length ?? 0) > 0)
    expect(defaults?.tags, 'MISSING_IN_OTHER_LOCALES.tag 须是默认语言已有的标签').toContain(
      MISSING_IN_OTHER_LOCALES.tag,
    )
  else
    expect(
      MISSING_IN_OTHER_LOCALES.tag,
      '默认语言没有标签：从 MISSING_IN_OTHER_LOCALES 去掉 tag',
    ).toBeUndefined()
})

for (const lang of languages) {
  const prefix = lang === defaultLocale ? '' : localePrefix(lang)

  test(`首页各区块（${lang}）`, async ({ page, baseURL }) => {
    // 东方站语言在东方站 Host 上访问：两站分开经营（D5），西方站 Host 上的页脚链接指向本站默认语言
    const east = EAST_TOOL_HOMES.includes(lang)
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    if (east) origin.hostname = 'east.localhost'
    const response = await page.goto(`${east ? origin.origin : ''}${prefix || '/'}`)
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('lang', lang)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // 语言首页是品牌落地页（openspec separate-landing-homepage）：工具表单与主词 H1 在关键词 URL 上，
    // 见 e2e/bazi.spec.ts、numerology.spec.ts；落地页区块由该 change 第 4 组的用例覆盖
    if (!EAST_TOOL_HOMES.includes(lang)) {
      // 西方站原营销板块迁往 /pricing（openspec add-numerology-tools 决策 3）
      // 定价页只卖积分包，不再有模板的功能/评价区块（Stripe 审核不接受虚构评价）
      await seedBillingCatalog()
      await page.goto(`${prefix}/pricing`)
      await expect(page.getByTestId('pricing-pack')).toHaveCount(2)
      await expect(page.getByText('Loved by builders')).toHaveCount(0)
      await expect(page.locator('section#testimonials')).toHaveCount(0)
    }
    // 页脚的法律页链接带当前语言前缀
    await expect(page.locator(`footer a[href="${prefix}/refund"]`)).toBeVisible()
  })

  test(`首页新区块：三步流程、编号产品矩阵与悬浮 AI 入口（${lang}）`, async ({ page }) => {
    // openspec add-ui-design-system 8.5：背书数值未配置时整个区块不渲染
    await page.goto(prefix || '/')
    const { stats, steps, products, aiEntry } = templateConfig.marketing
    if (stats.items.length === 0) {
      await expect(
        page.locator('section[aria-label]').filter({ has: page.locator('dl') }),
      ).toHaveCount(0)
    }
    await expect(page.locator('section#steps ol > li')).toHaveCount(steps.length)
    const cards = page.locator('section#products ol > li')
    await expect(cards).toHaveCount(products.length)
    for (const [index, card] of (await cards.all()).entries()) {
      await expect(card).toContainText(String(index + 1).padStart(2, '0'))
      await expect(card.locator('a')).toHaveCount(2)
    }

    const entry = page.locator('a.fixed[aria-label]')
    if (!aiEntry.enabled || !templateConfig.ai.text.enabled) {
      await expect(entry).toHaveCount(0)
      return
    }
    await expect(entry).toHaveAttribute('href', aiEntry.href)
    // 水合后键盘可聚焦（开发服务器首次编译较慢，放宽等待）
    await expect(
      page.locator('[data-theme-option="system"]').filter({ visible: true }),
    ).toBeEnabled({ timeout: 30_000 })
    await entry.focus()
    await expect(entry).toBeFocused()
    // 滚到页面底部：页脚链接位于入口与浮动主题切换之上，仍可点击
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      // 整个页脚内容盒（不含底部留白）都在入口上方
      const gap = await page.evaluate(() => {
        const footer = document.querySelector('footer')
        const entryEl = document.querySelector('a.fixed[aria-label]')
        if (!footer || !entryEl) return null
        const contentBottom =
          footer.getBoundingClientRect().bottom -
          Number.parseFloat(getComputedStyle(footer).paddingBottom)
        return entryEl.getBoundingClientRect().top - contentBottom
      })
      expect(gap, `width ${width}`).not.toBeNull()
      expect(gap ?? -1, `width ${width}`).toBeGreaterThanOrEqual(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
  })

  test(`博客列表、文章与标签（${lang}）`, async ({ page }) => {
    const response = await page.goto(`${prefix}/blog`)
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('lang', lang)
    // canonical 指向该语言所属站点的规范域名（en、es 为西方站，其余为东方站）
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      `${canonicalOrigin(lang)}${prefix}/blog`,
    )
    // 定时发布、未到期的文章：任何语言都不在列表里、直接访问 404（非 en 语言同时是跨语言缺失样例）
    await expect(page.locator(`a[href="${prefix}/blog/${SCHEDULED_POST}"]`)).toHaveCount(0)
    const fixture = BLOG_PUBLISHED[lang]
    if (!fixture) {
      // 没有文章的语言：空状态，不进索引但链接照常跟随，列表里没有文章链接；默认语言存在的文章与标签在这里 404
      await expect(page.getByRole('heading', { level: 2, name: blogEmptyText(lang) })).toBeVisible()
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        'content',
        'noindex, follow',
      )
      await expect(page.locator(`main a[href^="${prefix}/blog/"]`)).toHaveCount(0)
      for (const path of [
        `${prefix}/blog/${MISSING_IN_OTHER_LOCALES.post}`,
        ...(MISSING_IN_OTHER_LOCALES.tag
          ? [`${prefix}/blog/tags/${MISSING_IN_OTHER_LOCALES.tag}`]
          : []),
        `${prefix}/blog/${SCHEDULED_POST}`,
      ])
        expect((await page.goto(path))?.status(), path).toBe(404)
      return
    }
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0)
    const { post: slug, tag } = fixture.sample
    const post = page.locator(`a[href="${prefix}/blog/${slug}"]`).first()
    await expect(post).toBeVisible()
    await post.click()
    await expect(page).toHaveURL(new RegExp(`${prefix}/blog/${slug}$`))
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

    // 该语言有标签时，标签页列出样例文章（样例的文章与标签关联由此验证）；没有标签时不访问标签页
    if (tag) {
      await page.goto(`${prefix}/blog/tags/${tag}`)
      await expect(page.locator(`a[href="${prefix}/blog/${slug}"]`).first()).toBeVisible()
    }
    expect((await page.goto(`${prefix}/blog/${SCHEDULED_POST}`))?.status()).toBe(404)
  })

  test(`法律页（${lang}）`, async ({ page, request, baseURL }) => {
    // 法律页按站点分开（product-improve-ai-content D4）：东方站三种语言、西方站英文各有原文，
    // 隐私、条款与退款页含两站共用的运营主体段落（Lucinum LLC，两站账户各自独立）；有原文的页面可索引并进入本语言站点地图
    const copy = {
      en: {
        titles: ['Privacy Policy', 'Terms of Service', 'Refund Policy', 'Disclaimer'],
        footer: 'Disclaimer',
        cookies: 'Cookies',
        operator: 'operated by Lucinum LLC',
        body: {
          privacy: ['18 and over', 'never sell', 'DeepSeek', 'numerology and tarot'],
          terms: ['at least 18 years old', 'Limitation of liability'],
          refund: ['returned to your account automatically', 'When we do not refund'],
          disclaimer: ['reflective, not predictive', 'No prediction of the future'],
        },
      },
      'zh-Hant': {
        titles: ['隱私政策', '服務條款', '退款政策', '免責聲明'],
        footer: '免責聲明',
        cookies: 'Cookie',
        operator: '由 Lucinum LLC',
        body: {
          privacy: ['18 歲以上', '絕不出售', 'DeepSeek', '紫微斗數'],
          terms: ['年滿 18 歲', '責任限制'],
          refund: ['自動退回你的帳戶', '不予退款的情況'],
          disclaimer: ['反思性的，而非預測性的', '不預測未來'],
        },
      },
      'zh-Hans': {
        titles: ['隐私政策', '服务条款', '退款政策', '免责声明'],
        footer: '免责声明',
        cookies: 'Cookie',
        operator: '由 Lucinum LLC',
        body: {
          privacy: ['18 岁以上', '绝不出售', 'DeepSeek', '紫微斗数'],
          terms: ['年满 18 岁', '责任限制'],
          refund: ['自动退回你的账户', '不予退款的情况'],
          disclaimer: ['反思性的，而非预测性的', '不预测未来'],
        },
      },
      ko: {
        titles: ['개인정보처리방침', '이용약관', '환불 정책', '면책 고지'],
        footer: '면책 고지',
        cookies: '쿠키',
        operator: '유한책임회사 Lucinum LLC',
        body: {
          privacy: ['만 18세 이상', '절대 판매하지 않습니다', 'DeepSeek', '자미두수'],
          terms: ['만 18세 이상', '책임의 제한'],
          refund: ['자동으로 계정에 반환', '환불하지 않는 경우'],
          disclaimer: ['예측이 아니라 성찰', '미래를 예측하지 않음'],
        },
      },
      es: {
        titles: [
          'Política de privacidad',
          'Términos del servicio',
          'Política de reembolsos',
          'Aviso legal',
        ],
        footer: 'Aviso legal',
        cookies: 'Cookies',
        operator: 'Lucinum LLC',
        body: {
          privacy: ['18 años o más', 'Nunca vendemos', 'DeepSeek', 'numerología y tarot'],
          terms: ['al menos 18 años', 'Limitación de responsabilidad'],
          refund: ['vuelven a tu cuenta automáticamente', 'Cuándo no hacemos reembolsos'],
          disclaimer: ['prevalece la versión en inglés', 'No predice el futuro'],
        },
      },
      ja: {
        titles: ['プライバシーポリシー', '利用規約', '返金ポリシー', '免責事項'],
        footer: '免責事項',
        cookies: 'Cookie',
        operator: 'Lucinum LLC',
        body: {
          privacy: ['18 歳以上', '販売することは決して', 'DeepSeek', '紫微斗数'],
          terms: ['18 歳以上', '責任の制限'],
          refund: ['自動的にお客様のアカウントに返却', '返金できない場合'],
          disclaimer: ['算出と解釈', '未来を予言するものではありません'],
        },
      },
    }[lang]
    if (!copy) throw new Error(`Missing legal copy for ${lang}`)
    const site = lang === 'en' || lang === 'es' ? 'west' : 'east'
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    origin.hostname = `${site}.localhost`
    const slugs = ['privacy', 'terms', 'refund', 'disclaimer'] as const
    for (const [index, slug] of slugs.entries()) {
      const response = await page.goto(`${origin.origin}${prefix}/${slug}`)
      expect(response?.status(), slug).toBe(200)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.titles[index] ?? '')
      const article = page.locator('article')
      await expect(article).toHaveAttribute('lang', lang)
      // 联系邮箱按站点（东方站 support@ganjiday.com）
      await expect(article).toContainText(supportEmail(templateConfig, lang))
      for (const text of copy.body[slug]) await expect(article).toContainText(text)
      if (slug !== 'disclaimer') await expect(article).toContainText(copy.operator)
      // 西方站只描述数字命理与塔罗
      if (site === 'west') await expect(article).not.toContainText(/Bazi|Saju|Ziwei/)
      // 只从页脚进入，页头不出现法律页链接
      // 页头语言菜单的链接（带 hreflang，当前语言指向本页）不算法律页入口
      await expect(page.locator(`header a[href="${prefix}/${slug}"]:not([hreflang])`)).toHaveCount(
        0,
      )
      const footerLink = page.locator(`footer a[href="${prefix}/disclaimer"]:not([hreflang])`)
      await expect(footerLink).toHaveText(copy.footer)
      await expect(page.getByRole('note')).toHaveCount(0)
      await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0)
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        'href',
        `https://${templateConfig.sites[site].hosts[0]}${prefix}/${slug}`,
      )
    }
    // Cookie 条款并入隐私政策的一节
    await page.goto(`${origin.origin}${prefix}/privacy`)
    await expect(page.getByRole('heading', { name: copy.cookies, level: 2 })).toBeVisible()
    // 未发布语言（features/i18n/rollout.ts，如 pending 的 es）不进站点地图
    if (releaseState(site, lang) !== 'released') return
    const sitemap = await request.get(`/sitemap/${lang === 'en' ? 'en' : lang.toLowerCase()}.xml`, {
      headers: { host: origin.host },
    })
    expect(sitemap.status()).toBe(200)
    const xml = await sitemap.text()
    for (const slug of slugs)
      expect(xml).toContain(
        `<loc>https://${templateConfig.sites[site].hosts[0]}${prefix}/${slug}</loc>`,
      )
  })

  test(`文档站按 features.docs 开关（${lang}，当前 ${templateConfig.features.docs}）`, async ({
    page,
  }) => {
    for (const path of ['/docs', '/docs/getting-started']) {
      const response = await page.goto(`${prefix}${path}`)
      expect(response?.status(), path).toBe(templateConfig.features.docs ? 200 : 404)
    }
    if (!templateConfig.features.docs) {
      await page.goto(prefix || '/')
      await expect(page.locator(`a[href="${prefix}/docs"]`)).toHaveCount(0)
      return
    }
    await page.goto(`${prefix}/docs`)
    // 搜索在客户端执行：等水合完成（主题切换按钮在水合后才可用）再输入
    await expect(
      page.locator('[data-theme-option="system"]').filter({ visible: true }),
    ).toBeEnabled()
    await page.getByRole('searchbox').fill('template.config')
    await expect(page.locator(`search a[href="${prefix}/docs/configuration"]`)).toBeVisible()
  })
}
