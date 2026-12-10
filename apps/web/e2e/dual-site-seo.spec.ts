import { expect, test } from '@playwright/test'

const localSite = (baseURL: string | undefined, site: string) => {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = `${site}.localhost`
  return url.origin
}

// 使用者 2026-11-20 网址规则：两站 `/` 都是英文首页，不按浏览器语言跳转；韩语页面在 /ko，由访客点击提示或语言菜单进入
test('韩语浏览器打开东方站根路径停在英文首页，禁用 JS 同样不跳转；/ko 页头只链接本站韩语页面', async ({
  browser,
  baseURL,
}) => {
  const east = localSite(baseURL, 'east')
  const context = await browser.newContext({ locale: 'ko-KR' })
  const page = await context.newPage()
  await page.goto(`${east}/`)
  await expect(page).toHaveURL(`${east}/`)
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
  // 客户端提示建议韩语，点了才导航
  await expect(page.locator('[data-locale-prompt="ko"] a[hreflang="ko"]')).toHaveAttribute(
    'href',
    '/ko',
    { timeout: 30_000 },
  )
  await page.goto(`${east}/ko`)
  // 东方站只提供本站语言，不能把英语工具或无前缀营销地址带到东方站。
  const navigation = page.getByRole('navigation', { name: '도구', exact: true })
  const links = navigation.getByRole('link')
  // 页头导航（refresh-visual-system-warm D7）：工具收进下拉，每日运势与定价是一级项
  await expect(links).toHaveText(['오늘의 운세', '요금제'])
  await navigation.locator('summary').click()
  // 桌面导航的工具下拉（content-growth-v2-tools 决策 5，设计稿 Nav.dc.html，#294）：首页精选 5 项（主卡、季节位、副卡）、
  // 「역법과 띠」分组、末行「전체 도구」枢纽页；之后仍是一级项每日运势与定价。
  // 按日期变化的只有一处位置（featured.ts）：季节窗口（12-01～次年 2 月末）内首页出现年度色带，季节位让位，
  // 下拉第 2 位换成色带的年度报告页「<年份> 신년 사주」（带年份小标，annual-report-2027 决策 5，#398），토정비결
  // 进了色带、不再出现在下拉里；窗口外토정비결排在精选末位。新工具的「새 도구」小标到期不渲染
  const SEASONAL = /^(?:\d{4} 신년 사주\d{4}|토정비결(?:\d{4})?)$/
  const items = await navigation.locator('a, p').evaluateAll((nodes) =>
    nodes.map((node) => ({
      tag: node.tagName.toLowerCase(),
      text: (node.textContent ?? '').replace(/새 도구$/, ''),
      // 只看 DOM 顺序时，被样式隐藏的链接或标题也会通过；同时记下展开后是否真的可见
      visible: node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    })),
  )
  const texts = items.filter((item) => item.tag === 'a').map((item) => item.text)
  // 展开后每个链接都可见，且 DOM 里的链接与可访问链接（getByRole 不含隐藏元素）完全一致
  expect(
    items.filter((item) => item.tag === 'a' && !item.visible).map((item) => item.text),
    '展开后不可见的链接',
  ).toEqual([])
  expect((await links.allTextContents()).map((text) => text.replace(/새 도구$/, ''))).toEqual(texts)
  // 恰好一条完整匹配的季节链接，只能在第 2 位（窗口内的年度报告页）或第 5 位（窗口外的토정비결）
  const seasonal = texts.flatMap((text, index) => (SEASONAL.test(text) ? [index] : []))
  expect(seasonal, texts.join(' | ')).toHaveLength(1)
  expect([1, 4], texts.join(' | ')).toContain(seasonal[0])
  // 去掉这一条后，其余链接整组精确比较（多出的 토정비결… 链接会留在这里使比较失败）
  expect(texts.filter((_, index) => index !== seasonal[0])).toEqual([
    '만세력',
    '사주궁합',
    '띠궁합',
    '무료 타로',
    '띠',
    '전체 도구→',
    '오늘의 운세',
    '요금제',
  ])
  // 分组标题恰好一个、可见，并紧接在 5 项精选之后、「띠」之前
  const headings = items.flatMap((item, index) =>
    item.tag === 'p' && item.text === '역법과 띠' ? [index] : [],
  )
  expect(headings, items.map((item) => item.text).join(' | ')).toEqual([5])
  expect(items[5]?.visible, '分组标题可见').toBe(true)
  await expect(navigation.getByText('역법과 띠', { exact: true })).toBeVisible()
  expect(items[6]).toEqual({ tag: 'a', text: '띠', visible: true })
  // 工具枢纽可见，且链接到本语言的全部工具页
  const hub = navigation.locator('a[data-nav-hub]')
  await expect(hub).toHaveCount(1)
  await expect(hub).toBeVisible()
  await expect(hub).toHaveAttribute('href', `/ko/${encodeURI('도구')}`)
  for (const link of await links.all()) await expect(link).toHaveAttribute('href', /^\/ko(?:\/|$)/)
  const noJs = await browser.newContext({ javaScriptEnabled: false, locale: 'ko-KR' })
  const staticPage = await noJs.newPage()
  await staticPage.goto(`${east}/`)
  await expect(staticPage).toHaveURL(`${east}/`)
  await expect(staticPage.locator('[data-locale-prompt]')).toHaveCount(0)
  await noJs.close()
  await context.close()
})

// openspec fix-seo-canonical-indexing：规范地址收敛、认证页 noindex、匿名可访问公开内容与 x-default
test('规范地址：旧英文入口页、结尾斜杠与东方站裸路径一次永久跳转，保留路径与查询', async ({
  request,
  baseURL,
}) => {
  const local = baseURL ?? 'http://localhost:3000'
  for (const [site, from, to] of [
    // 使用者 2026-11-20：东方站 `/` 是英文首页（不跳转），旧地址 /en 301 过去
    ['east', '/en', '/'],
    ['east', '/zh-hant/', '/zh-hant'],
    ['east', '/zh-hant/pricing/?a=1', '/zh-hant/pricing?a=1'],
    // 东方站根路径英文页面（/pricing、/privacy 等，5b）在本地预览主机上可直接访问（正式域名发布前仍 301，
    // 见 rollout.test.ts），这里用不是东方站英文页面的裸路径验证跳转
    ['east', '/newsletter?ref=x', '/zh-hant/newsletter?ref=x'],
    ['west', '/pricing/', '/pricing'],
    ['west', '/en/pricing', '/pricing'],
  ] as const) {
    const host = new URL(localSite(baseURL, site)).host
    const response = await request.get(`${local}${from}`, {
      maxRedirects: 0,
      // 不属于东方站其他语言的浏览器语言与不带 Accept-Language 的爬虫一样落到繁中
      headers: { host, 'accept-language': 'en-US' },
    })
    expect(response.status(), `${site} ${from}`).toBe(301)
    const location = new URL(response.headers().location ?? '', localSite(baseURL, site))
    expect(location.pathname + location.search, `${site} ${from}`).toBe(to)
    // 目标直接返回 200，匿名可访问
    const target = await request.get(`${local}${to}`, { maxRedirects: 0, headers: { host } })
    expect(target.status(), `${site} ${to}`).toBe(200)
  }
})

test('认证页 noindex，?redirect= 变体 canonical 为不带参数的登录页；公开页匿名可访问且 x-default 为同页', async ({
  page,
  request,
  baseURL,
}) => {
  const local = baseURL ?? 'http://localhost:3000'
  for (const [site, path, canonical] of [
    ['west', '/login?redirect=%2Flife-path-number%2F22', 'https://arcanumber.com/login'],
    ['west', '/register', 'https://arcanumber.com/register'],
    ['east', '/ko/login?redirect=%2Fko%2Fpricing', 'https://ganjiday.com/ko/login'],
  ] as const) {
    const response = await page.goto(`${localSite(baseURL, site)}${path}`)
    expect(response?.status(), path).toBe(200)
    expect(response?.headers()['x-robots-tag'], path).toContain('noindex')
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical)
  }
  const robotsTxt = await (
    await request.get(`${local}/robots.txt`, {
      headers: { host: new URL(localSite(baseURL, 'west')).host },
    })
  ).text()
  expect(robotsTxt).not.toContain('/login')

  // 公开内容匿名可访问，不跳登录；页头登录链接不带随页面变化的回跳参数
  await page.goto(`${localSite(baseURL, 'west')}/tarot`, { waitUntil: 'networkidle' })
  await expect(page).toHaveURL(`${localSite(baseURL, 'west')}/tarot`)
  const login = page.locator('header a[rel="nofollow"]')
  await expect(login).toHaveAttribute('href', '/login')
  const east = await page.goto(`${localSite(baseURL, 'east')}/ko/pricing`)
  expect(east?.status()).toBe(200)
  // 定价页有东方站英文版本（2026-11-21 发布）：x-default 为同一页面的东方站英文版本
  await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
    'href',
    'https://ganjiday.com/pricing',
  )
  // 没有英文版本的页面 x-default 仍为繁中同页
  await page.goto(`${localSite(baseURL, 'east')}/ko/newsletter`)
  await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
    'href',
    'https://ganjiday.com/zh-hant/newsletter',
  )
})

test('Host 决定地图索引与抓取规则；内部入口不对外暴露', async ({ request, baseURL }) => {
  const east = baseURL ?? 'http://localhost:3000'
  const west = east
  const eastOptions = { headers: { host: new URL(localSite(baseURL, 'east')).host } }
  const westOptions = { headers: { host: new URL(localSite(baseURL, 'west')).host } }
  const index = await request.get(`${east}/sitemap.xml`, eastOptions)
  expect(index.status()).toBe(200)
  expect(await index.text()).toContain('https://ganjiday.com/sitemap/ko.xml')
  // 东方站 en 子图：东方站根路径英文页面（2026-11-21 发布），只有东方站地址
  expect(await index.text()).toContain('https://ganjiday.com/sitemap/en.xml')
  const english = await (await request.get(`${east}/sitemap/en.xml`, eastOptions)).text()
  expect(english).toContain('<loc>https://ganjiday.com/</loc>')
  expect(english).toContain('<loc>https://ganjiday.com/bazi-calculator</loc>')
  expect(english).not.toContain('arcanumber.com')
  expect(english).not.toContain('/life-path-number')
  const korean = await request.get(`${east}/sitemap/ko.xml`, eastOptions)
  expect(korean.status()).toBe(200)
  expect(await korean.text()).toContain('<loc>https://ganjiday.com/ko</loc>')
  expect(await korean.text()).not.toContain('<loc>https://arcanumber.com/')
  expect((await request.get(`${west}/sitemap/ko.xml`, westOptions)).status()).toBe(404)
  expect((await request.get(`${east}/_site/east`, eastOptions)).status()).toBe(404)
  expect((await request.get(`${east}/_site/east.html`, eastOptions)).status()).toBe(404)
  expect((await request.get(`${east}/%5fsite/east`, eastOptions)).status()).toBe(404)
  const rules = await (await request.get(`${east}/robots.txt`, eastOptions)).text()
  for (const path of ['/app', '/admin', '/api', '/*?r=', '/*&r='])
    expect(rules).toContain(`Disallow: ${path}`)
  expect(rules).toContain('Sitemap: https://ganjiday.com/sitemap.xml')
  expect(
    (await request.get(`${east}/ko?r=shared`, eastOptions)).headers()['x-robots-tag'],
  ).toContain('noindex')
})

test('两站分开经营：不属于本站的语言返回本站 404，东方站 / 为英文首页且不按浏览器语言跳转', async ({
  page,
  request,
  baseURL,
}) => {
  // APIRequestContext 不解析 *.localhost，按 Host 头区分站点（同上一个用例）
  const local = baseURL ?? 'http://localhost:3000'
  const as = (site: string) => ({
    maxRedirects: 0,
    headers: { host: new URL(localSite(baseURL, site)).host },
  })
  for (const path of ['/zh-hant', '/zh-hans/pricing', '/ko/'])
    expect((await request.get(`${local}${path}`, as('west'))).status(), path).toBe(404)
  // 东方站 `/en/<英文页面>` 301 到无前缀地址（2026-11-21 发布后），其他 `/en/*` 404
  const prefixed = await request.get(`${local}/en/pricing`, as('east'))
  expect(prefixed.status()).toBe(301)
  expect(new URL(prefixed.headers().location ?? '', local).pathname).toBe('/pricing')
  expect((await request.get(`${local}/en/tarot`, as('east'))).status()).toBe(404)
  // 404 使用根布局的本站品牌标题
  const missing = await request.get(`${local}/zh-hant/faq`, as('west'))
  expect(missing.status()).toBe(404)
  expect(await missing.text()).toMatch(/<title>[^<]*\| Arcanumber<\/title>/)
  const east = localSite(baseURL, 'east')

  for (const language of [undefined, 'zh-CN', 'ko-KR', 'ja-JP']) {
    const root = await request.get(`${local}/`, {
      ...as('east'),
      headers: { ...as('east').headers, ...(language ? { 'accept-language': language } : {}) },
    })
    expect(root.status(), language).toBe(200)
    expect(root.headers().location, language).toBeUndefined()
  }
  const response = await page.goto(`${east}/`)
  expect(response?.status()).toBe(200)
  await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('AI')
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://ganjiday.com/',
  )
  await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveAttribute(
    'href',
    'https://ganjiday.com/',
  )
  await expect(page.locator('link[rel="alternate"][hreflang="ko"]')).toHaveAttribute(
    'href',
    'https://ganjiday.com/ko',
  )
  // 东方站英文落地页（2026-11-21 发布）：正文链接东方站英文工具页；其他语言入口在页头与页脚的语言菜单
  await expect(page.locator('main a[href="/bazi-calculator"]').first()).toBeVisible()
  await expect(page.locator('header a[hreflang="zh-Hans"]').first()).toHaveAttribute(
    'href',
    '/zh-hans',
  )
  await expect(page.locator('a[href*="arcanumber"]')).toHaveCount(0)
})

test('两站 FAQ 汇总页与 llms.txt 按 Host 输出', async ({ request, baseURL }) => {
  const origin = baseURL ?? 'http://localhost:3000'
  const eastOptions = { headers: { host: new URL(localSite(baseURL, 'east')).host } }
  const westOptions = { headers: { host: new URL(localSite(baseURL, 'west')).host } }
  for (const [path, options] of [
    ['/zh-hant/faq', eastOptions],
    ['/faq', westOptions],
  ] as const) {
    const response = await request.get(`${origin}${path}`, options)
    expect(response.status(), path).toBe(200)
    expect(await response.text()).toContain('"@type":"FAQPage"')
  }
  const east = await request.get(`${origin}/llms.txt`, eastOptions)
  expect(east.status()).toBe(200)
  expect(east.headers()['content-type']).toContain('text/plain')
  const text = await east.text()
  expect(text).toContain('https://ganjiday.com/zh-hant')
  expect(text).not.toContain('arcanumber.com')
  const rules = await (await request.get(`${origin}/robots.txt`, eastOptions)).text()
  expect(rules).toContain('User-agent: GPTBot\nAllow: /\nDisallow: /app')
})

// 回归：东方站没有无前缀默认语言，英文浏览器访问无前缀认证页曾按 baseLocale 渲染成英文 + Arcanumber
test('东方站无前缀认证页跳到东方站语言与品牌，西方站保持英文原地渲染', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ locale: 'en-US' })
  const page = await context.newPage()
  const east = localSite(baseURL, 'east')
  for (const [path, title] of [
    ['/login', '登入'],
    ['/register', '建立帳號'],
  ] as const) {
    await page.goto(`${east}${path}`)
    await expect(page).toHaveURL(`${east}/zh-hant${path}`)
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hant')
    await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
    // 页头品牌为东方站品牌（注册页的分站提示会提到 Arcanumber，因此只断言品牌元素）
    await expect(page.getByText('干支日', { exact: true })).toBeVisible()
    await expect(page.getByText('Arcanumber', { exact: true })).toHaveCount(0)
  }
  const west = localSite(baseURL, 'west')
  for (const [path, title] of [
    ['/login', 'Sign in'],
    ['/register', 'Create an account'],
  ] as const) {
    await page.goto(`${west}${path}`)
    await expect(page).toHaveURL(`${west}${path}`)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
    await expect(page.getByText('Arcanumber', { exact: true })).toBeVisible()
  }
  await context.close()
})
