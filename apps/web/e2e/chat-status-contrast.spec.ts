import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { fixtureDb, register, simulateClientIp } from './fixtures.ts'
import { stubTurnstile } from './turnstile.ts'

// 项目守卫（与 scripts/check-warning-exception.test.mjs 配套）：brandContrast 对「状态配色 warning / --surface-2」登记了例外，
// 前提是对话页「未完成」徽标实际落在页面底色上。这里在真实页面上取徽标文字色与它下面逐层叠加的底色，
// 浅色与深色都要求 ≥ 4.5:1。失败时说明前提变了：浅色 --warning 改用 #875700 并提交使用者确认（见守卫测试的报错）。

type Rgba = [number, number, number, number]

test('对话页「未完成」徽标在实际底色上浅色与深色都 ≥ 4.5:1', async ({ page }) => {
  await simulateClientIp(page)
  await stubTurnstile(page)
  await register(page, `status-contrast-${randomUUID()}@example.com`)
  const slug = new URL(page.url()).pathname.split('/')[2] ?? ''
  const sql = fixtureDb()
  const conversation = randomUUID()
  try {
    const [owner] = await sql`select o.id as workspace, m.user_id as "user" from organization o
      join member m on m.organization_id = o.id where o.slug = ${slug}`
    if (!owner) throw new Error('Missing registered workspace')
    await sql`insert into ai_conversation (id, workspace_id, user_id, title, model_key)
      values (${conversation}, ${owner.workspace}, ${owner.user}, 'Status contrast', 'e2e-status')`
    await sql`insert into ai_message (id, conversation_id, workspace_id, role, parts, status)
      values (${randomUUID()}, ${conversation}, ${owner.workspace}, 'user',
        ${sql.json([{ type: 'text', text: 'Question' }])}, 'completed')`
    // 刷新后仍为 streaming 的助手消息显示为「未完成」（message-parts.tsx statusProps）
    await sql`insert into ai_message (id, conversation_id, workspace_id, role, parts, status)
      values (${randomUUID()}, ${conversation}, ${owner.workspace}, 'assistant',
        ${sql.json([{ type: 'text', text: 'Partial answer' }])}, 'streaming')`
  } finally {
    await sql.end()
  }

  for (const dark of [false, true]) {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
    await page.goto(`/app/${slug}/chat/${conversation}`)
    await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark)
    const badge = page.getByText('Incomplete', { exact: true })
    await expect(badge).toBeVisible()
    const ratio = await badge.evaluate((el) => {
      const probe = document.createElement('canvas').getContext('2d')
      if (!probe) throw new Error('no canvas')
      // 任何 CSS 颜色（含 oklab / color-mix）经 canvas 换成 sRGB
      const rgba = (color: string): Rgba => {
        probe.clearRect(0, 0, 1, 1)
        probe.fillStyle = color
        probe.fillRect(0, 0, 1, 1)
        const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data
        return [r / 255, g / 255, b / 255, a / 255]
      }
      const over = (top: Rgba, bottom: Rgba): Rgba => [
        top[0] * top[3] + bottom[0] * (1 - top[3]),
        top[1] * top[3] + bottom[1] * (1 - top[3]),
        top[2] * top[3] + bottom[2] * (1 - top[3]),
        1,
      ]
      // 从页面根到徽标逐层叠加背景色，得到徽标文字实际所在的底色
      const chain: Element[] = []
      for (let node: Element | null = el; node; node = node.parentElement) chain.unshift(node)
      let ground: Rgba = [1, 1, 1, 1]
      for (const node of chain) ground = over(rgba(getComputedStyle(node).backgroundColor), ground)
      const text = over(rgba(getComputedStyle(el).color), ground)
      const lum = (c: Rgba) =>
        [0, 1, 2]
          .map((i) => {
            const v = c[i] ?? 0
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
          })
          .reduce((sum, v, i) => sum + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0)
      const [hi, lo] = [lum(text), lum(ground)].sort((x, y) => y - x)
      return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05)
    })
    expect(ratio, dark ? 'dark' : 'light').toBeGreaterThanOrEqual(4.5)
  }
})
