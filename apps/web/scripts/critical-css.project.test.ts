import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { projectCriticalCssAllowRules } from './critical-css.project.mjs'
import { DEFAULT_ALLOW_RULES, usedCss } from './marketing-html.mjs'

const brand = readFileSync(new URL('../src/styles/brand.css', import.meta.url), 'utf8')
const allowRules = [...projectCriticalCssAllowRules(DEFAULT_ALLOW_RULES)]

it('预渲染时未知主题偏好，首帧也保留页脚主题选中样式', async () => {
  const html = '<html><head></head><body><footer></footer></body></html>'
  const css = (await usedCss(html, brand, { allowRules })).replace(/\s+/g, '')
  for (const theme of ['light', 'dark', 'system']) {
    const option = `[data-theme-pref="${theme}"][data-theme-option="${theme}"]`
    expect(css).toContain(`${option}::before`)
  }
})

it.each(['ja', 'ko', 'zh-Hant', 'zh-Hans'])(
  '东方站 %s 首页首帧即按完整样式的标题规则换行',
  async (lang) => {
    const html = `<html data-site="east" lang="${lang}"><head></head><body><h1 id="landing-title"></h1></body></html>`
    const css = (await usedCss(html, brand, { allowRules })).replace(/\s+/g, '')
    const locale = lang.split('-')[0]
    const rule = css
      .split('}')
      .find((r) => r.includes(`:is(h1,h2,h3,h4,h5,h6,[data-slot="card-title"]):lang(${locale})`))
    expect(rule, '请在 critical-css.project.mjs 保留标题的 :lang() 换行规则').toContain(
      `word-break:${lang === 'ja' ? 'auto-phrase' : 'keep-all'}`,
    )
    expect(rule).toContain('overflow-wrap:anywhere')
  },
)
