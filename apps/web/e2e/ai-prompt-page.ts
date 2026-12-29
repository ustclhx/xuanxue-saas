import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { fixtureDb, simulateClientIp } from './fixtures.ts'

/** AI 引荐问询两份用例（ai-prompt-smoke.spec.ts、ai-prompt.spec.ts）的公共步骤 */
export const BAZI = `/zh-hant/${encodeURI('八字排盤')}`
export const LIFE_PATH = '/life-path-number'
export const FROM_AI = '?utm_source=chatgpt.com'
/** 带生日打开就直接出结果 */
export const BAZI_RESULT = `#r=${encodeShareInput({ year: '1990', month: '5', day: '15', time: '10:30' })}`
export const LIFE_PATH_RESULT = `#r=${encodeShareInput({ date: '1987-11-29' })}`

export const card = (page: Page) => page.locator('[data-slot="ai-prompt"]')

export function siteOrigin(baseURL: string | undefined, site: 'east' | 'west') {
  const url = new URL(baseURL ?? '')
  url.hostname = `${site}.localhost`
  return url.origin
}

/** 离线用例不访问外部地址（统计、验证脚本）；每条用例一个模拟 IP，不占别的用例的限流额度 */
export async function setup(page: Page, origin: string) {
  await page.context().route('**/*', (route) => {
    const url = route.request().url()
    return url.startsWith('http') && new URL(url).origin !== origin
      ? route.abort()
      : route.fallback()
  })
  await simulateClientIp(page)
}

/** 只认本次写进去的那一条，查完删掉 */
export function trackedPrompt() {
  const text = `想看自己的八字 ${randomUUID().slice(0, 8).replace(/\d/g, 'x')}`
  return {
    text,
    async take() {
      const sql = fixtureDb()
      try {
        return await sql`delete from ai_prompt_answer where prompt like ${`%${text}%`}
          returning site, source, prompt, landing_path, locale`
      } finally {
        await sql.end()
      }
    },
  }
}
