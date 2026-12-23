import { describe, expect, it } from 'vitest'
import { contentSecurityPolicy, withSecurityHeaders } from './security-headers.ts'

const referrerPolicy = 'strict-origin-when-cross-origin'

describe('统一安全响应头', () => {
  it('只补缺失的头，保留上游策略与 Cookie，且不修改输入', () => {
    const upstream = new Headers({
      'X-Frame-Options': 'SAMEORIGIN',
      'X-Content-Type-Options': 'upstream',
      'Referrer-Policy': 'no-referrer',
      'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
      'Content-Security-Policy': "default-src 'none'",
      'Content-Security-Policy-Report-Only': "default-src 'none'",
    })
    upstream.append('set-cookie', 'a=1; HttpOnly')
    upstream.append('set-cookie', 'b=2; HttpOnly')
    const result = withSecurityHeaders(upstream, { referrerPolicy, https: true })
    expect([...result]).toEqual([...upstream])
    expect(result.getSetCookie()).toEqual(upstream.getSetCookie())
    expect(
      withSecurityHeaders(new Headers(), { referrerPolicy, https: false }).get('X-Frame-Options'),
    ).toBe('DENY')
    expect(upstream.get('x-request-id')).toBeNull()
  })

  it.each([false, true])('基础头和 HSTS（https=%s）', (https) => {
    const result = withSecurityHeaders({}, { referrerPolicy, https })
    expect(result.get('X-Frame-Options')).toBe('DENY')
    expect(result.get('X-Content-Type-Options')).toBe('nosniff')
    expect(result.get('Referrer-Policy')).toBe(referrerPolicy)
    expect(result.get('Strict-Transport-Security')).toBe(
      https ? 'max-age=31536000; includeSubDomains' : null,
    )
    expect(result.get('Content-Security-Policy')).toBeNull()
    expect(result.get('Content-Security-Policy-Report-Only')).toContain("frame-ancestors 'none'")
  })

  it('CSP 只授权本请求 nonce 与精确集成域名', () => {
    const csp = contentSecurityPolicy({
      referrerPolicy,
      https: true,
      nonce: 'request-nonce',
      r2AccountId: 'a'.repeat(32),
      sentryDsn: 'https://public@ingest.sentry.io/123',
    })
    expect(csp).toContain(
      "script-src 'self' 'nonce-request-nonce' https://challenges.cloudflare.com",
    )
    expect(csp).toContain('https://static.cloudflareinsights.com')
    expect(csp).toContain('https://checkout.stripe.com')
    expect(csp).toContain('https://billing.stripe.com')
    expect(csp).toContain(`https://${'a'.repeat(32)}.r2.cloudflarestorage.com`)
    expect(csp).toContain('https://ingest.sentry.io')
    expect(csp).not.toContain('public@')
    expect(csp).not.toContain('*')
    expect(csp.split('; ').find((directive) => directive.startsWith('script-src'))).not.toContain(
      'unsafe-inline',
    )
  })

  it('未配置 pvuv 时策略不含 pvuv；配置后只多出脚本与上报两个来源', () => {
    for (const options of [
      { referrerPolicy, https: true },
      {
        referrerPolicy,
        https: true,
        nonce: 'n',
        clarity: true,
        analyticsOrigin: 'https://stats.example',
      },
    ]) {
      const off = contentSecurityPolicy({ ...options, pvuv: false })
      expect(contentSecurityPolicy(options)).toBe(off)
      expect(off).not.toContain('pvuv')
      const on = contentSecurityPolicy({ ...options, pvuv: true })
      expect(on.replace(' https://www.pvuv.ai', '').replace(' https://in.pvuv.ai', '')).toBe(off)
    }
  })

  it('pvuv 上报主机只出现在 connect-src，脚本主机只在 script-src，其他取资源的指令都不放行', () => {
    // 策略目前是 Report-Only，不拦截；真正挡住图片信标等方式的是客户端传输闸（features/analytics/pvuv-transport.ts）
    for (const clarity of [false, true]) {
      const directives = contentSecurityPolicy({
        referrerPolicy,
        https: true,
        nonce: 'n',
        clarity,
        pvuv: true,
      })
        .split('; ')
        .map((directive) => directive.split(' '))
      const allowing = (host: string) =>
        directives
          .filter((words) => words.some((word) => word.includes(host)))
          .map(([name]) => name)
      expect(allowing('in.pvuv.ai')).toEqual(['connect-src'])
      expect(allowing('www.pvuv.ai')).toEqual(['script-src'])
      // 通配或只写协议的源也会放行上报主机：img / frame / media / font / form-action / default 等都不能有
      for (const [name, ...sources] of directives)
        if (name !== 'script-src' && name !== 'connect-src')
          expect(
            sources.filter(
              (source) => ['*', 'https:', 'http:'].includes(source) || source.includes('pvuv'),
            ),
          ).toEqual([])
    }
  })
})

it('静态首页用内容哈希授权主题与水合脚本，保留原字节和缓存头', async () => {
  const { withStaticSecurityHeaders } = await import('./security-headers.ts')
  const html =
    '<html><script nonce="build-time">theme()</script><script>hydrate(\x00\r\n)</script><script src="/assets/app.js"></script></html>'
  const response = await withStaticSecurityHeaders(
    new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8', etag: 'static-version' },
    }),
    { referrerPolicy, https: true },
  )
  const hash = async (script: string) =>
    `'sha256-${Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script))).toString('base64')}'`
  const csp = response.headers.get('Content-Security-Policy-Report-Only')
  expect(csp).toContain(await hash('theme()'))
  expect(csp).toContain(await hash('hydrate(\uFFFD\n)'))
  expect(csp).not.toContain('nonce-build-time')
  expect(response.headers.get('etag')).toBe('static-version')
  expect(await response.text()).toBe(html)
})

it('304 不替换缓存 HTML 原有的脚本授权策略', async () => {
  const { withStaticSecurityHeaders } = await import('./security-headers.ts')
  const response = await withStaticSecurityHeaders(
    new Response(null, { status: 304, headers: { etag: 'same-document' } }),
    { referrerPolicy, https: true },
  )
  expect(response.status).toBe(304)
  expect(response.headers.get('Content-Security-Policy-Report-Only')).toBeNull()
  expect(response.headers.get('X-Frame-Options')).toBe('DENY')
})

describe('分析域名的 CSP', () => {
  it('未配置时不放行任何分析域名，配置后只放行本环境实例', () => {
    const none = contentSecurityPolicy({ referrerPolicy, https: true })
    expect(none).not.toMatch(/plausible|clarity/)
    const policy = contentSecurityPolicy({
      referrerPolicy,
      https: true,
      analyticsOrigin: 'https://plausible.example/x',
    })
    expect(policy).toMatch(/script-src [^;]*https:\/\/plausible\.example/)
    expect(policy).toMatch(/connect-src [^;]*https:\/\/plausible\.example/)
    expect(policy).not.toContain('clarity')
  })

  it('只有显式配置 Clarity 才放行其域名', () => {
    const policy = contentSecurityPolicy({ referrerPolicy, https: true, clarity: true })
    expect(policy).toMatch(/script-src [^;]*https:\/\/www\.clarity\.ms/)
    expect(policy).toMatch(/connect-src [^;]*https:\/\/\*\.clarity\.ms/)
  })
})
