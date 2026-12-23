import { AppError } from '@xuanxue/shared'
import { describe, expect, it, vi } from 'vitest'
import { publicReadFunctionId } from '../../../scripts/public-read-function-ids.ts'
import { baseLocale, getLocale, isLocale } from '../../paraglide/runtime.js'
import { PUBLIC_READ_HEADER } from '../../server/public-read.ts'
import type { WebRuntime } from '../../server/runtime.ts'
import { templateConfig } from '../../server/template-config.ts'
import { languageLocale, languageUrl, preferredLocale } from './preference.ts'
import { localizeRequest } from './request.server.ts'
import { overrideRelease } from './rollout-fixture.ts'
import { readRequestSession, withSessionCache } from './session.server.ts'

vi.mock('@xuanxue/auth', async (original) => ({
  ...(await original<typeof import('@xuanxue/auth')>()),
  requireFreshSession: vi.fn(async ({ headers }) => {
    // 模拟数据库不可达：会话读取抛出非 AppError
    if (headers.get('x-db-down')) throw new Error('connect ECONNREFUSED')
    return {
      user: { id: headers.get('x-user'), locale: headers.get('x-locale') },
      session: {},
    }
  }),
}))
vi.mock('@xuanxue/shared/log', () => ({ log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const runtime = { db: {}, auth: {} } as Pick<WebRuntime, 'db' | 'auth'>

const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
const origin = 'https://arcanumber.com'
const east = 'https://ganjiday.com'

describe('请求级语言与只读会话隔离', () => {
  it('并发账号请求各自保留会话与语言，同一请求只读取一次会话', async () => {
    const { requireFreshSession } = await import('@xuanxue/auth')
    vi.mocked(requireFreshSession).mockClear()
    const run = (locale: string, site = origin) => {
      const request = new Request(`${site}/account`, {
        headers: { 'x-user': locale, 'x-locale': locale },
      })
      const handle = async () => {
        await pause()
        const [a, b] = await Promise.all([
          readRequestSession({ headers: request.headers } as Parameters<
            typeof readRequestSession
          >[0]),
          readRequestSession({ headers: request.headers } as Parameters<
            typeof readRequestSession
          >[0]),
        ])
        return Response.json({ locale: getLocale(), a: a.user.id, b: b.user.id })
      }
      return localizeRequest(request, runtime, () =>
        templateConfig.i18n.enabled ? handle() : withSessionCache(handle),
      )
    }
    const responses = await Promise.all([run('ko', east), run('en')])
    expect(await Promise.all(responses.map((response) => response.json()))).toEqual([
      {
        locale: templateConfig.i18n.enabled && isLocale('ko') ? 'ko' : baseLocale,
        a: 'ko',
        b: 'ko',
      },
      {
        locale: templateConfig.i18n.enabled && isLocale('en') ? 'en' : baseLocale,
        a: 'en',
        b: 'en',
      },
    ])
    expect(requireFreshSession).toHaveBeenCalledTimes(2)
  })

  it('公开 server function 用同源来源页的 URL 语言，Cookie 不覆盖营销页', async () => {
    const request = new Request(`${origin}/_serverFn/test`, {
      headers: { referer: `${origin}/zh-hant/pricing`, cookie: 'PARAGLIDE_LOCALE=en' },
    })
    const response = await localizeRequest(request, runtime, async () => new Response(getLocale()))
    expect(await response.text()).toBe(
      templateConfig.i18n.enabled && isLocale('zh-Hant') ? 'zh-Hant' : baseLocale,
    )
    expect(
      languageUrl(
        new Request(request, { headers: { referer: 'https://other.test/zh-hant/pricing' } }),
      ).pathname,
    ).toBe('/_serverFn/test')
  })

  it('语言识别不消耗 server function 的 POST 请求体', async () => {
    const request = new Request(`${origin}/_serverFn/test`, {
      method: 'POST',
      body: 'zh',
      headers: { referer: `${origin}/pricing` },
    })
    const response = await localizeRequest(
      request,
      runtime,
      async () => new Response(await request.text()),
    )
    expect(await response.text()).toBe('zh')
  })

  it('独立请求缓存上下文结束后不再复用会话', async () => {
    const { requireFreshSession } = await import('@xuanxue/auth')
    vi.mocked(requireFreshSession).mockClear()
    const options = { headers: new Headers({ 'x-user': 'one' }) } as Parameters<
      typeof readRequestSession
    >[0]
    await withSessionCache(() =>
      Promise.all([readRequestSession(options), readRequestSession(options)]),
    )
    await readRequestSession(options)
    expect(requireFreshSession).toHaveBeenCalledTimes(2)
  })
})

it('账号语言只在多语言模式读取，单语言忽略 Cookie 和账号偏好', async () => {
  const { requireFreshSession } = await import('@xuanxue/auth')
  vi.mocked(requireFreshSession).mockClear()
  const request = new Request(`${east}/account`, {
    headers: { 'x-user': 'one', 'x-locale': 'zh-Hant', cookie: 'PARAGLIDE_LOCALE=en' },
  })
  const response = await localizeRequest(request, runtime, async () => new Response(getLocale()))
  expect(await response.text()).toBe(
    templateConfig.i18n.enabled && isLocale('zh-Hant') ? 'zh-Hant' : baseLocale,
  )
  expect(requireFreshSession).toHaveBeenCalledTimes(templateConfig.i18n.enabled ? 1 : 0)
  if (!templateConfig.i18n.enabled) {
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('location')).toBeNull()
  }
})

describe.runIf(templateConfig.i18n.enabled)('应用区按本站语言回退', () => {
  const localeOf = async (url: string, headers: Record<string, string>) => {
    const response = await localizeRequest(
      new Request(url, { headers: { 'x-user': 'one', ...headers } }),
      runtime,
      async () => new Response(getLocale()),
    )
    return response.text()
  }

  // 使用者 2026-11-20：不按浏览器语言或偏好 Cookie 选语言；没有账号语言时固定为东方站第一个语言
  it('东方站未保存语言时固定用繁体中文，不看浏览器语言', async () => {
    expect(await localeOf(`${east}/app`, { 'accept-language': 'ko-KR,ko;q=0.9' })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { 'accept-language': 'zh-CN' })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { 'accept-language': 'en-US' })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, {})).toBe('zh-Hant')
  })

  it('东方站保存了另一站语言时不显示该语言，回退到繁体中文；本站账号语言照用', async () => {
    // 东方站英文未发布时 en 只是西方站语言
    const restore = overrideRelease({ east: { en: 'pending' } })
    try {
      expect(await localeOf(`${east}/app`, { 'x-locale': 'en' })).toBe('zh-Hant')
      expect(
        await localeOf(`${east}/app`, { 'x-locale': 'en', cookie: 'locale-preference=ko' }),
      ).toBe('zh-Hant')
    } finally {
      restore()
    }
    expect(await localeOf(`${east}/app`, { 'x-locale': 'es' })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { 'x-locale': 'zh-Hans' })).toBe('zh-Hans')
  })

  it('东方站英文已发布（2026-11-21）：东方站账号语言为 en 时应用区用英文；ja 同样是本站语言', async () => {
    expect(await localeOf(`${east}/app`, { 'x-locale': 'en' })).toBe('en')
    expect(await localeOf(`${east}/app`, { 'x-locale': 'ja' })).toBe('ja')
  })

  // 账号没设语言时按访客进来的站点语言：页面语言（客户端跳转）→ 同源来源页的语言前缀 → 语言 Cookie，都须属于本站
  it('账号没设语言：按进来的站点语言显示，各站各语言', async () => {
    for (const [site, path, expected] of [
      [east, '/ja', 'ja'],
      [east, '/ko/pricing', 'ko'],
      [east, '/zh-hans', 'zh-Hans'],
      [east, '/zh-hant/register', 'zh-Hant'],
      [origin, '/es', 'es'],
      [origin, '/pricing', 'en'],
    ] as const) {
      expect(await localeOf(`${site}/app`, { referer: `${site}${path}` }), path).toBe(expected)
      expect(await localeOf(`${site}/_serverFn/x`, { 'x-page-lang': expected }), path).toBe(
        expected,
      )
    }
    expect(await localeOf(`${east}/app`, { cookie: 'PARAGLIDE_LOCALE=ko' })).toBe('ko')
    expect(await localeOf(`${origin}/app`, { cookie: 'PARAGLIDE_LOCALE=es' })).toBe('es')
  })

  it('进来的语言优先于 Cookie；不属于本站、跨站与应用区来源不算，回退本站规则', async () => {
    expect(
      await localeOf(`${east}/app`, { referer: `${east}/ja`, cookie: 'PARAGLIDE_LOCALE=ko' }),
    ).toBe('ja')
    expect(await localeOf(`${east}/app`, { referer: `${east}/es` })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { cookie: 'PARAGLIDE_LOCALE=es' })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { referer: `${origin}/es` })).toBe('zh-Hant')
    expect(await localeOf(`${east}/app`, { referer: `${east}/app/u-1` })).toBe('zh-Hant')
    // 东方站无前缀页面是英文页面（英文首页、英文工具页、英文认证页）
    for (const path of ['/', '/bazi-calculator', '/pricing', '/login'])
      expect(await localeOf(`${east}/app`, { referer: `${east}${path}` }), path).toBe('en')
    // 来源只有域名时可能是首页，也可能是收紧了来源的带令牌页面：有语言记录以记录为准，没有才当英文首页
    expect(
      await localeOf(`${east}/app`, { referer: `${east}/`, cookie: 'PARAGLIDE_LOCALE=ko' }),
    ).toBe('ko')
    // 带普通参数的首页是完整来源：东方站是英文首页；西方站无前缀来源一律跳过、看语言记录（见下一条用例），与主分支相同
    const campaign = '/?utm_source=x'
    expect(
      await localeOf(`${east}/app`, {
        referer: `${east}${campaign}`,
        cookie: 'PARAGLIDE_LOCALE=ko',
      }),
    ).toBe('en')
    expect(
      await localeOf(`${origin}/app`, {
        referer: `${origin}${campaign}`,
        cookie: 'PARAGLIDE_LOCALE=es',
      }),
    ).toBe('es')
    // 语言无从判断（没有来源页、没有 Cookie）时仍回退到繁体中文
    expect(await localeOf(`${east}/app`, {})).toBe('zh-Hant')
    expect(await localeOf(`${origin}/app`, { 'x-page-lang': 'ja' })).toBe('en')
  })

  // 来源页这一级只认本站已开放的语言前缀与东方站无前缀英文页面；西方站没有前缀或前缀不认识都跳过，交给 Cookie
  it('来源页没有本站语言前缀时跳过，继续用有效的 Cookie', async () => {
    for (const path of [
      '/fil/pricing',
      '/zh-hant-hk/pricing',
      '/f%72/pricing',
      '/fr/pricing',
      '/ES/pricing',
      '/ja/pricing',
      '/pricing',
      '/',
    ])
      expect(
        await localeOf(`${origin}/account`, {
          referer: `${origin}${path}`,
          cookie: 'PARAGLIDE_LOCALE=es',
        }),
        path,
      ).toBe('es')
    for (const path of ['/fr/pricing', '/es/pricing'])
      expect(
        await localeOf(`${east}/app`, { referer: `${east}${path}`, cookie: 'PARAGLIDE_LOCALE=ko' }),
        path,
      ).toBe('ko')
    // 没有可用前缀、也没有 Cookie：本站默认
    expect(await localeOf(`${origin}/account`, { referer: `${origin}/fil/pricing` })).toBe('en')
    expect(await localeOf(`${origin}/account`, { referer: `${origin}/pricing` })).toBe('en')
    // 本站开放的前缀照旧优先于 Cookie
    expect(
      await localeOf(`${origin}/account`, {
        referer: `${origin}/es/pricing`,
        cookie: 'PARAGLIDE_LOCALE=en',
      }),
    ).toBe('es')
    // 页面语言不属于本站时同样跳过
    expect(
      await localeOf(`${origin}/_serverFn/x`, {
        'x-page-lang': 'fr',
        cookie: 'PARAGLIDE_LOCALE=es',
      }),
    ).toBe('es')
  })

  it('后台界面语言不写成前台语言：从后台发出的请求忽略页面语言头', async () => {
    const admin = { referer: `${east}/admin/users`, 'x-page-lang': 'en' }
    expect(await localeOf(`${east}/_serverFn/x`, admin)).toBe('zh-Hant')
    expect(await localeOf(`${east}/_serverFn/x`, { ...admin, cookie: 'PARAGLIDE_LOCALE=ko' })).toBe(
      'ko',
    )
  })

  it('邮件链接带的语言：没设语言的账号按它显示并记进 Cookie，账号设了语言的不变', async () => {
    const open = async (url: string, headers: Record<string, string> = {}) => {
      const response = await localizeRequest(
        new Request(url, { headers: { 'x-user': 'one', ...headers } }),
        runtime,
        async () => new Response(getLocale()),
      )
      return [await response.text(), response.headers.get('set-cookie')?.split(';')[0] ?? null]
    }
    const path = '/app/u-1/readings/r-1'
    for (const locale of ['en', 'ko', 'ja', 'zh-Hans'])
      expect(await open(`${east}${path}?lang=${locale}`), locale).toEqual([
        locale,
        `PARAGLIDE_LOCALE=${locale}`,
      ])
    expect((await open(`${east}${path}?lang=en`, { cookie: 'PARAGLIDE_LOCALE=ko' }))[0]).toBe('en')
    // 不属于本站、不认识的值忽略
    expect((await open(`${east}${path}?lang=es`))[0]).toBe('zh-Hant')
    expect((await open(`${east}${path}?lang=%3Cscript%3E`))[0]).toBe('zh-Hant')
    expect((await open(`${east}${path}?lang=en`, { 'x-locale': 'ko' }))[0]).toBe('ko')
    // 后台地址带语言参数不理会
    expect((await open(`${east}/admin?lang=en`, { cookie: 'PARAGLIDE_LOCALE=ko' }))[0]).not.toBe(
      'en',
    )
  })

  it('账号设了语言时照旧以账号为准，不看进来的语言与 Cookie', async () => {
    expect(
      await localeOf(`${east}/app`, {
        'x-locale': 'ko',
        referer: `${east}/ja`,
        'x-page-lang': 'zh-Hans',
        cookie: 'PARAGLIDE_LOCALE=zh-Hant',
      }),
    ).toBe('ko')
    expect(await localeOf(`${origin}/app`, { 'x-locale': 'en', referer: `${origin}/es` })).toBe(
      'en',
    )
  })

  it('西方站只用英文；未登记的预览 Host 沿用账号语言', async () => {
    expect(await localeOf(`${origin}/app`, { 'x-locale': 'ko' })).toBe('en')
    expect(await localeOf(`${origin}/app`, {})).toBe('en')
    expect(
      await localeOf('https://xuanxue-web-staging.saas-jobs.workers.dev/app', { 'x-locale': 'ko' }),
    ).toBe('ko')
  })
})

describe.runIf(templateConfig.i18n.enabled)('未登录的应用区不沿用外站语言 Cookie', () => {
  const signedOut = async (
    url: string,
    cookie: string,
    accept = '',
    extra: Record<string, string> = {},
  ) => {
    const { requireFreshSession } = await import('@xuanxue/auth')
    vi.mocked(requireFreshSession).mockRejectedValueOnce(
      new AppError('SESSION_REQUIRED', 'Sign in required', { status: 401 }),
    )
    const response = await localizeRequest(
      new Request(url, { headers: { cookie, 'accept-language': accept, ...extra } }),
      runtime,
      async () => new Response(getLocale()),
    )
    return { locale: await response.text(), setCookie: response.headers.get('set-cookie') }
  }

  it('未登录打开邮件里的应用区链接：按链接语言处理并记进 Cookie', async () => {
    const result = await signedOut(`${east}/app/u-1/readings/r-1?lang=en`, '')
    expect(result.locale).toBe('en')
    expect(result.setCookie).toContain('PARAGLIDE_LOCALE=en')
    expect((await signedOut(`${east}/app?lang=es`, 'PARAGLIDE_LOCALE=ko')).locale).toBe('ko')
  })

  it('西方站残留 zh-Hans Cookie：按英文处理并更正 Cookie（登录跳转不生成 /zh-hans/login）', async () => {
    const result = await signedOut(`${origin}/app?buy=reading_single`, 'PARAGLIDE_LOCALE=zh-Hans')
    expect(result.locale).toBe('en')
    expect(result.setCookie).toMatch(/^PARAGLIDE_LOCALE=en;/)
  })

  it('东方站残留外站语言 Cookie 回退到繁体中文（不看浏览器语言）；本站语言 Cookie 与无 Cookie 不改动', async () => {
    const restore = overrideRelease({ east: { en: 'pending' } })
    try {
      const east1 = await signedOut(`${east}/app`, 'PARAGLIDE_LOCALE=en', 'ko-KR')
      expect(east1).toEqual({
        locale: 'zh-Hant',
        setCookie: expect.stringMatching(/^PARAGLIDE_LOCALE=zh-Hant;/),
      })
    } finally {
      restore()
    }
    // es 只属于西方站
    expect(await signedOut(`${east}/app`, 'PARAGLIDE_LOCALE=es', 'ko-KR')).toEqual({
      locale: 'zh-Hant',
      setCookie: expect.stringMatching(/^PARAGLIDE_LOCALE=zh-Hant;/),
    })
    // 东方站英文已发布：en Cookie 是本站语言，不改动
    expect(await signedOut(`${east}/app`, 'PARAGLIDE_LOCALE=en')).toEqual({
      locale: 'en',
      setCookie: null,
    })
    expect(await signedOut(`${east}/app`, 'PARAGLIDE_LOCALE=zh-Hans')).toEqual({
      locale: 'zh-Hans',
      setCookie: null,
    })
    expect(await signedOut(`${origin}/app`, '')).toEqual({ locale: 'en', setCookie: null })
  })

  // 入口语言只用于已登录且账号没设语言的应用区；未登录时外站 Cookie 照旧更正为本站默认语言
  it('未登录：来源页与页面语言不参与，外站语言 Cookie 仍更正为本站默认语言', async () => {
    expect(
      await signedOut(`${origin}/app`, 'PARAGLIDE_LOCALE=ja', '', {
        referer: `${origin}/es`,
        'x-page-lang': 'es',
      }),
    ).toEqual({ locale: 'en', setCookie: expect.stringMatching(/^PARAGLIDE_LOCALE=en;/) })
    expect(
      await signedOut(`${east}/app`, 'PARAGLIDE_LOCALE=es', '', { referer: `${east}/ja` }),
    ).toEqual({ locale: 'zh-Hant', setCookie: expect.stringMatching(/^PARAGLIDE_LOCALE=zh-Hant;/) })
  })
})

describe('首次访问建议', () => {
  it('按 Accept-Language 的 q 权重、地区语言和禁用项匹配，默认语言也尊重优先级', () => {
    const zh = isLocale('zh-Hant') ? 'zh-Hant' : baseLocale
    expect(preferredLocale('fr,zh-TW;q=0.8,en;q=0.2')).toBe(zh)
    expect(preferredLocale('zh-hant-tw')).toBe(zh)
    expect(preferredLocale('zh-CN,zh;q=0.9')).toBe(isLocale('zh-Hans') ? 'zh-Hans' : baseLocale)
    expect(preferredLocale('zh-SG')).toBe(isLocale('zh-Hans') ? 'zh-Hans' : baseLocale)
    expect(preferredLocale('zh-TW,zh-CN;q=0.5')).toBe(zh)
    expect(preferredLocale('ko-KR,ko;q=0.9,en;q=0.8')).toBe(isLocale('ko') ? 'ko' : baseLocale)
    expect(preferredLocale('zh;q=0,en;q=0.9')).toBe(isLocale('en') ? 'en' : baseLocale)
    expect(preferredLocale('en-US;q=0.9,zh;q=0.8')).toBe(isLocale('en') ? 'en' : baseLocale)
    expect(preferredLocale('zh;q=oops,fr')).toBe(baseLocale)
  })
})

it('浏览器语言按主语言匹配新语言；带地区的 pt-BR 不匹配 pt-PT（add-locales-eu-ja 1.7）', () => {
  const locales = ['en', 'zh-Hant', 'ja', 'es', 'pt-BR'] as const
  expect(languageLocale('ja-JP', locales)).toBe('ja')
  expect(languageLocale('es-MX', locales)).toBe('es')
  expect(languageLocale('es-419', locales)).toBe('es')
  expect(languageLocale('pt', locales)).toBe('pt-BR')
  expect(languageLocale('pt-BR', locales)).toBe('pt-BR')
  expect(languageLocale('pt-PT', locales)).toBeUndefined()
  expect(languageLocale('ko-KR', ['en', 'ko'])).toBe('ko')
})

// 模板 0.8.0 同类用例（multilingual-seo 2.4）按两站改写：默认语言前缀与大小写的 301 由站点守卫负责（site/gate.test.ts），
// 这里只验证公开页语言不受请求头与 Cookie 影响、不写语言 Cookie
describe.runIf(templateConfig.i18n.enabled)('公开页语言只由 URL 决定（template 0.8.0）', () => {
  const render = (url: string, headers: Record<string, string>) =>
    localizeRequest(new Request(url, { headers }), runtime, async () =>
      Response.json({ locale: getLocale() }),
    )
  const variants: Record<string, string>[] = [
    {},
    { 'accept-language': 'zh-CN,zh;q=0.9' },
    { 'accept-language': 'en-US,en;q=0.9' },
    { 'accept-language': 'ar' },
    { cookie: 'PARAGLIDE_LOCALE=ko' },
    { cookie: 'PARAGLIDE_LOCALE=en' },
    {
      'sec-fetch-dest': 'document',
      'accept-language': 'zh-CN',
      cookie: 'PARAGLIDE_LOCALE=zh-Hans',
    },
  ]

  it('不同 Accept-Language 与 Cookie 下状态、Location 与语言一致，且没有语言 Set-Cookie', async () => {
    for (const [url, locale] of [
      [`${origin}/`, 'en'],
      [`${origin}/pricing`, 'en'],
      [`${east}/`, 'en'],
      [`${east}/zh-hant`, 'zh-Hant'],
      [`${east}/zh-hans/pricing`, 'zh-Hans'],
      [`${east}/ko/pricing`, 'ko'],
    ] as const) {
      for (const headers of variants) {
        const response = await render(url, headers)
        expect(response.headers.get('set-cookie'), url).toBeNull()
        expect(
          { status: response.status, location: response.headers.get('location') },
          url,
        ).toEqual({ status: 200, location: null })
        expect(await response.json(), url).toEqual({ locale })
      }
    }
  })

  it('写入请求（POST）不改语言 Cookie：旧标签页换号后的提示保持旧页语言', async () => {
    const response = await localizeRequest(
      new Request(`${east}/account`, {
        method: 'POST',
        headers: { 'x-user': 'one', 'x-locale': 'ko' },
      }),
      runtime,
      async () => new Response(getLocale()),
    )
    expect(await response.text()).toBe('ko')
    expect(response.headers.get('set-cookie')).toBeNull()
  })
})

describe('公开读取只对服务端登记的函数生效（不只信请求头）', () => {
  // 开发服务器的函数 ID：base64url 编码的 {file, export}；生产构建由 generateFunctionId 给登记函数加前缀
  const devId = (file: string, name: string) =>
    Buffer.from(
      JSON.stringify({
        file: `/${file}?tss-serverfn-split`,
        export: `${name}_createServerFn_handler`,
      }),
    ).toString('base64url')
  const call = (id: string) =>
    localizeRequest(
      new Request(`${origin}/_serverFn/${id}`, {
        headers: {
          [PUBLIC_READ_HEADER]: '1',
          'x-user': 'one',
          'x-locale': other ?? baseLocale,
          cookie: `PARAGLIDE_LOCALE=${baseLocale}`,
          referer: `${origin}/account`,
        },
      }),
      runtime,
      async () => new Response(getLocale()),
    )
  // 账号语言只认本站（西方站）的语言，取西方站的另一种语言
  const other = templateConfig.sites.west.locales.find((locale) => locale !== baseLocale)

  it('请求头发往受保护函数（通知读取）时照常同步账号语言并返回私有缓存头', async () => {
    if (!templateConfig.i18n.enabled || !other) return
    const { requireFreshSession } = await import('@xuanxue/auth')
    vi.mocked(requireFreshSession).mockClear()
    for (const id of [
      devId('src/features/notifications/notifications.functions.ts', 'getNotifications'),
      publicReadFunctionId(
        'src/features/notifications/notifications.functions.ts',
        'getNotifications',
      ),
      // 伪造的 ID：任意十六进制、旧前缀加公开函数 ID、公开函数 ID 加后缀，都不在构建时的集合里
      'a'.repeat(64),
      `public-read-${publicReadFunctionId('src/features/marketing/pricing.functions.ts', 'getMarketingPricing')}`,
      `${publicReadFunctionId('src/features/marketing/pricing.functions.ts', 'getMarketingPricing')}x`,
    ]) {
      const response = await call(id)
      expect(await response.text()).toBe(other)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(response.headers.get('set-cookie')).toContain(`PARAGLIDE_LOCALE=${other}`)
    }
    expect(requireFreshSession).toHaveBeenCalledTimes(5)
  })

  it('登记的公开读取函数不读会话，按语言 Cookie 继续', async () => {
    if (!templateConfig.i18n.enabled || !other) return
    const { requireFreshSession } = await import('@xuanxue/auth')
    vi.mocked(requireFreshSession).mockClear()
    for (const id of [
      devId('src/features/marketing/pricing.functions.ts', 'getMarketingPricing'),
      // 生产构建的定价读取 ID：框架默认 ID，与 0.21.1 生产包相同，发布前打开的页面照常可用
      'c05ac382f275eea1c31b8fc2da11eb53154d99a62de17d502d2b4db48fde05c0',
      // 尾斜杠、多余路径段：与框架分发一致，只取 /_serverFn/ 后的首个路径段
      'c05ac382f275eea1c31b8fc2da11eb53154d99a62de17d502d2b4db48fde05c0/',
      'c05ac382f275eea1c31b8fc2da11eb53154d99a62de17d502d2b4db48fde05c0/extra',
    ]) {
      const response = await call(id)
      expect(await response.text()).toBe(baseLocale)
      expect(response.headers.get('cache-control')).toBeNull()
      expect(response.headers.get('set-cookie')).toBeNull()
    }
    expect(requireFreshSession).not.toHaveBeenCalled()
  })
})

describe('数据库故障时公开页导航降级（public-site-availability）', () => {
  it('已登录访客的 server function 读会话失败时按无账号语言继续并记警告', async () => {
    const { log } = await import('@xuanxue/shared/log')
    vi.mocked(log.warn).mockClear()
    for (const path of ['/_serverFn/blog-post', '/account']) {
      const request = new Request(`${origin}${path}`, {
        headers: { 'x-db-down': '1', 'x-user': 'one', 'x-locale': 'zh' },
      })
      const response = await localizeRequest(
        request,
        runtime,
        async () => new Response(getLocale()),
      )
      expect(response.status, path).toBe(200)
      expect(await response.text(), path).toBe(baseLocale)
      expect(response.headers.get('set-cookie'), path).toBeNull()
    }
    if (templateConfig.i18n.enabled)
      expect(log.warn).toHaveBeenCalledWith('i18n.account_locale_read_failed', { code: undefined })
  })
})
