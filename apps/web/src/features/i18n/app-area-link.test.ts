import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

// 全站来源策略只带域名（security-headers.ts）：从公开页整页打开应用区时，服务端只能从链接自带的 `lang` 知道访客在看哪种语言。
// 这里守住公开页面上进应用区的链接都带着它；浏览器里的结果见 e2e/entry-locale.spec.ts。

const ROOT = join(import.meta.dirname, '../../../../..')
const DIRS = ['apps/web/src', 'plugins']

/** 只在应用区或后台里出现、或只在服务端生成地址的文件：语言已由账号或语言 Cookie 决定 */
const IN_APP = [
  /^apps\/web\/src\/features\/(?:app-shell|settings|deletion|daily|credits|notifications|ui-preview)\//,
  /^apps\/web\/src\/features\/ai\/(?:chat-|conversation-list|subject-chat)/,
  /^apps\/web\/src\/features\/billing\/customer\.functions\.ts$/,
  /^apps\/web\/src\/features\/profiles\/profiles-page\.tsx$/,
  /^apps\/web\/src\/features\/readings\/(?:report-page|report-chat|chart-result-context)\.tsx?$/,
  /^apps\/web\/src\/routes\/(?:app|account|admin)\//,
  /^plugins\/(?:agents|media)\//,
  /^plugins\/studio\/src\/web\/ui\//,
]

/** 进应用区的写法：路由链接、普通链接、整页前往；`<AppAreaLink>` 与包在 withEntryLocale 里的不算 */
const RAW = [
  /<Link\b[^>]*?\bto=(?:"|\{['"`])\/(?:app|account)\b/g,
  /<a\b[^>]*?\bhref=(?:"|\{['"`])\/(?:app|account)\b/g,
  /location\.(?:assign|replace)\(\s*['"`]\/(?:app|account)\b/g,
  /location\.href\s*=\s*['"`]\/(?:app|account)\b/g,
  /\bnavigate\(\{\s*to:\s*['"`]\/(?:app|account)\b/g,
]

const rawEntries = (source: string) => RAW.flatMap((pattern) => source.match(pattern) ?? [])

const files = DIRS.flatMap((dir) =>
  readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /(?<!\.test)\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !/node_modules|\/dist\/|\/paraglide\/|\.gen\.ts$/.test(path)),
)

it('公开页面上进应用区的链接都带当前页面的语言', () => {
  const problems = files.flatMap((path) => {
    const file = relative(ROOT, path)
    if (IN_APP.some((pattern) => pattern.test(file))) return []
    return rawEntries(readFileSync(path, 'utf8')).map(
      (entry) =>
        `${file}: ${entry.replace(/\s+/g, ' ')} 没带页面语言，新标签或禁用脚本打开会换语言：路由链接改用 <AppAreaLink>，` +
        '整页前往用 withEntryLocale(地址, 页面语言)；只在应用区里出现的文件加进本测试的 IN_APP',
    )
  })
  expect(problems).toEqual([])
})

it('认得出各种漏带语言的写法，不误报已带的', () => {
  for (const source of [
    '<Link to="/app" search={x}>',
    '<Link\n  key={id}\n  to="/app/$slug"',
    '<a href="/account">',
    '<a className="x" href={`/app/${slug}`}>',
    'window.location.assign(`/app/${slug}`)',
    "window.location.href = '/account'",
    "navigate({ to: '/app' })",
  ])
    expect(rawEntries(source), source).toHaveLength(1)
  for (const source of [
    '<AppAreaLink to="/app">',
    '<Link to="/about">',
    '<Link to="/apple">',
    "<a href={withEntryLocale('/app', getLocale())}>",
    'window.location.assign(withEntryLocale(`/app/${slug}`, pageLocale))',
  ])
    expect(rawEntries(source), source).toEqual([])
})
