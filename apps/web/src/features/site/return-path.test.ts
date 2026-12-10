import { describe, expect, it } from 'vitest'
import { signInDestination, withPageFragment } from '../auth/sign-in-destination.ts'
import { withEntryLocale } from '../i18n/entry-locale.ts'
import { safeReturnPath } from './return-path.ts'

const locales = ['en', 'zh-Hant', 'ko']

describe('登录与支付后的回跳地址（specs/multi-site「账号与付费跨站可用」）', () => {
  it('接受本站页面的相对路径与简单查询串', () => {
    for (const path of ['/', '/ko/', '/zh-hant/bazi', '/ko/manseryeok?checkout=success', '/app'])
      expect(safeReturnPath(path, locales)).toBe(path)
  })

  it('拒绝其他 Host、协议相对地址、反斜杠与片段', () => {
    for (const path of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/ko/#r=abc',
      '/ko/?next=https://evil.example',
      'ko/',
      '',
      undefined,
      `/${'a'.repeat(1100)}`,
    ])
      expect(safeReturnPath(path, locales)).toBeUndefined()
  })

  it('点路径段与编码的点、斜杠不接受：合并后可能落到接口或认证页', () => {
    for (const value of [
      '/app/../api/auth/sign-out',
      '/app/./x',
      '/app/%2e%2e/login',
      '/app/%2E%2E/api',
      '/app/x%2f..%2f..%2fapi',
      '/app%5c..%5capi',
      '/ko/../login',
    ])
      expect(safeReturnPath(value, locales), value).toBeUndefined()
    expect(safeReturnPath('/app/u-1/readings/r-1?lang=en', locales)).toBe(
      '/app/u-1/readings/r-1?lang=en',
    )
  })

  it('认证页、接口与内部路径不作为回跳目标，带语言前缀时同样排除', () => {
    for (const path of [
      '/login',
      '/ko/login',
      '/zh-hant/register',
      '/api/auth/sign-out',
      '/_serverFn/x',
    ])
      expect(safeReturnPath(path, locales)).toBeUndefined()
  })

  it('登录页 redirect：保留账号页与邀请规则，新增本站页面，其余回到当前语言的首页', () => {
    const search = (redirect: string) => `?redirect=${encodeURIComponent(redirect)}`
    const home = '/ko'
    expect(signInDestination(search('/account'), home)).toBe('/account')
    expect(signInDestination(search('/ko/manseryeok'), home)).toBe('/ko/manseryeok')
    expect(signInDestination(search('/app?returnTo=%2Fko%2F'), home)).toBe('/app?returnTo=%2Fko%2F')
    expect(signInDestination(search('/accept-invitation?id=nope'), home)).toBe('/ko')
    expect(signInDestination(search('//evil.example'), home)).toBe('/ko')
    expect(signInDestination('', home)).toBe('/ko')
    expect(signInDestination('')).toBe('/')
  })
})

describe('登录后回到个人空间某一页时接回片段', () => {
  it('只接在应用区地址后面', () => {
    expect(withPageFragment('/app/u-1/readings/r-1', '#part-2')).toBe(
      '/app/u-1/readings/r-1#part-2',
    )
    expect(withPageFragment('/app/u-1/readings/r-1?lang=en', '#x')).toBe(
      '/app/u-1/readings/r-1?lang=en#x',
    )
    expect(withPageFragment('/app/u-1', '')).toBe('/app/u-1')
    expect(withPageFragment('/app/u-1', '#')).toBe('/app/u-1')
    expect(withPageFragment('/zh-hant', '#x')).toBe('/zh-hant')
    expect(withPageFragment('/account', '#x')).toBe('/account')
  })

  it('邮件回跳地址的语言参数写在片段前面', () => {
    expect(withEntryLocale('/app/u-1/readings/r-1#part-2', 'ko')).toBe(
      '/app/u-1/readings/r-1?lang=ko#part-2',
    )
    expect(withEntryLocale('/app/u-1?tab=a#part-2', 'ko')).toBe('/app/u-1?tab=a&lang=ko#part-2')
    expect(withEntryLocale('/account', 'ko')).toBe('/account?lang=ko')
  })
})
