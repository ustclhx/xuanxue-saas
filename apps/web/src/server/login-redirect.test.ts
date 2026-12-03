import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PAGE_PATH_HEADER } from '../features/i18n/auth-locale.ts'

// 守卫：服务端转登录页只能经 server/login-redirect.server.ts 的 loginRedirect（保留语言与站点、整页加载）。
// 直接 redirect 到 '/login'（href 或 to）在客户端跳转时会按应用区的「英文」重新加前缀，东方站落到西方站品牌
// 的英文登录页（2026-12-03 线上问题）。客户端整页跳转（window.location）要用 localizeHref('/login', …)。
const SRC = join(import.meta.dirname, '..')
const ALLOWED = new Set(['server/login-redirect.server.ts'])

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'paraglide' ? [] : files(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('转登录页的写法', () => {
  it('不直接 redirect 到 /login，不用未本地化的整页地址', () => {
    const problems: string[] = []
    for (const path of files(SRC)) {
      const file = relative(SRC, path)
      const source = readFileSync(path, 'utf8')
      if (
        !ALLOWED.has(file) &&
        /redirect\(\{[^)]*?(?:href|to):\s*(?:LOGIN_PATH|['"`]\/login)/s.test(source)
      )
        problems.push(`${file}：改用 server/login-redirect.server.ts 的 loginRedirect(回跳地址)`)
      if (/location\.(?:assign|replace|href\s*=)\(?\s*['"`]\/login/.test(source))
        problems.push(`${file}：整页跳转登录页用 localizeHref('/login', { locale: getLocale() })`)
    }
    expect(problems).toEqual([])
  })
})

it('客户端中间件发出的页面路径请求头与服务端读取的同名（start.ts 写字面量以免多带模块进首页脚本）', () => {
  expect(readFileSync(join(SRC, 'start.ts'), 'utf8')).toContain(`'${PAGE_PATH_HEADER}'`)
})
