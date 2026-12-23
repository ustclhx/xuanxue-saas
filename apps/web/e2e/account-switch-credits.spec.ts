import { readFileSync } from 'node:fs'
import { expect as baseExpect, type Page, test } from '@playwright/test'
import { grant } from '@xuanxue/credits'
import { newId } from '@xuanxue/shared'
import { signUnlockToken } from '../src/features/readings/unlock.ts'
import { encodeShareInput } from '../src/features/tools/share.ts'
import { actionDb, actor, serializer } from './billing-actions-helper.ts'
import { removeModel, seedChatModel } from './chat-fixtures.ts'
import {
  adminMessage,
  fixtureDb,
  hydrated,
  message,
  PASSWORD,
  simulateClientIp,
} from './fixtures.ts'
import { chooseOption } from './select.ts'
import { DUMMY_TURNSTILE_TOKEN, stubTurnstile } from './turnstile.ts'

// 事项 255 端到端验收：
// 1. 公开工具结果页（西方站 es + 东方站 ko）：已登录旧页遇封禁/过期/换号点「解锁详批」与「用这个结果问 AI」均留页按初始语言提示、
//    不跳登录页、出生信息不泄露、新号积分/每日积分/报告/对话 0 变化；访客页中途在另一标签页登已验证老号 B 后点解锁/问 AI 及
//    支付回跳中途换号均由服务端 409 拦截，且 B 每日积分记录为 0、余额不变；
// 2. 应用区（东方站 zh-Hans）：换号且另一标签页改语言 Cookie 后，报告列表删报告（409 与 500）、对话列表新建/改名/归档、
//    对话页发消息均按初始语言提示，原草稿/报告保留，按钮不卡死，新号零扣分零写入。

const expect = baseExpect.configure({ timeout: 30_000 })

const MODEL_KEY = `e2e-switch-credits-${newId()}`
const PACK_PLAN = newId()
const PACK_PRICE = newId()

function authSecret(): string {
  const fromEnv = process.env.BETTER_AUTH_SECRET?.trim()
  if (fromEnv) return fromEnv
  const vars = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
  const secret = vars.match(/^BETTER_AUTH_SECRET=(.+)$/m)?.[1]?.trim()
  if (!secret) throw new Error('apps/web/.dev.vars 缺少 BETTER_AUTH_SECRET')
  return secret
}

function serverFnId(url: string): string {
  const segment = new URL(url).pathname.split('/').at(-1) ?? ''
  return Buffer.from(segment, 'base64url').toString('utf8')
}

async function signUp(page: Page, prefix: string) {
  const email = `switch-credits-${prefix}-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'Switch Test', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

async function grantCredits(email: string, amount: number) {
  const who = await actor(email)
  const db = actionDb()
  try {
    await grant(db, {
      workspaceId: who.workspaceId,
      source: 'admin',
      sourceRef: `e2e-switch:${newId()}`,
      amount,
    })
  } finally {
    await db.$client.end()
  }
  return who
}

test.beforeAll(async () => {
  const sql = fixtureDb()
  try {
    await sql`insert into ai_model (id, key, kind, provider, provider_model_id, pricing)
      values (${newId()}, ${MODEL_KEY}, 'text', 'anthropic', 'mock-model',
        ${sql.json({ mode: 'token', inputPer1k: 1, outputPer1k: 1 })})`
    await sql`insert into plan (id, key, name, type, credits, features, sort, active)
      values (${PACK_PLAN}, ${`e2e-switch-pack-${PACK_PLAN}`}, 'E2E Switch Pack', 'credit_pack', 50,
        '{}'::jsonb, 1000, false)`
    await sql`insert into plan_price (id, plan_id, provider, provider_price_id, interval, amount, currency, active)
      values (${PACK_PRICE}, ${PACK_PLAN}, 'stripe', ${`e2e:${PACK_PRICE}`}, null, 299, 'usd', false)`
  } finally {
    await sql.end()
  }
})

test.afterAll(async () => {
  const sql = fixtureDb()
  try {
    await sql`delete from setting where key in ('readings.numerology-full.modelKey', 'readings.saju-full.modelKey')`
    await sql`delete from plan_price where id = ${PACK_PRICE}`
    await sql`delete from plan where id = ${PACK_PLAN}`
    await sql`delete from ai_model where key = ${MODEL_KEY}`
  } finally {
    await sql.end()
  }
})

const TOOL_CASES = [
  {
    site: 'west',
    locale: 'es',
    otherLocale: 'en',
    path: '/es/numero-de-vida',
    login: '/es/login',
    kind: 'numerology-full',
    share: { date: '1987-11-29' },
    result: '#life-path-result',
    input: 'input[name="birthDate"]',
  },
  {
    site: 'east',
    locale: 'ko',
    otherLocale: 'zh-Hans',
    path: `/ko/${encodeURIComponent('만세력')}`,
    login: '/ko/login',
    kind: 'saju-full',
    share: { year: '1990', month: '5', day: '15', time: '10:30', gender: 'male' },
    result: '#pillars',
    input: 'input[name="year"], [name="year"]',
  },
] as const

for (const item of TOOL_CASES)
  test(`${item.site} ${item.locale}：公开结果页旧页换号/过期/封禁与访客中途登老号均拦截不扣分`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(240_000)
    const origin = new URL(baseURL ?? 'http://localhost:3000')
    if (item.site === 'east') origin.hostname = 'east.localhost'
    const context = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
    const sql = fixtureDb()
    const text = (key: string) => message(key, item.locale)
    const fragment = encodeShareInput(item.share)
    const url = `${origin.origin}${item.path}#r=${fragment}`
    const loginRedirects: string[] = []
    const fragmentLeaks: string[] = []
    const page = await context.newPage()
    try {
      await stubTurnstile(page)
      await simulateClientIp(page)
      // 管理员开启对应详批模型（清 KV 设置缓存）
      await page.goto('/privacy')
      const adminEmail = await signUp(page, `admin-${item.site}`)
      await sql`update "user" set role = 'admin' where email = ${adminEmail}`
      await page.goto('/admin/settings')
      await hydrated(page)
      const form = page.getByRole('form', { name: adminMessage('admin_paid_readings') })
      await chooseOption(form.locator(`#reading-model-${item.kind}`), MODEL_KEY)
      await form.getByRole('button', { name: adminMessage('admin_save_paid_readings') }).click()
      await expect(form.getByRole('status')).toBeVisible()

      await context.clearCookies()
      await page.goto('/privacy')
      const otherEmail = await signUp(page, `other-${item.site}`)
      const otherActor = await grantCredits(otherEmail, 500)
      const ownerEmail = await signUp(page, `owner-${item.site}`)
      const ownerActor = await grantCredits(ownerEmail, 500)

      const endSessions = () =>
        sql`delete from session where user_id in
          (select id from "user" where email in (${ownerEmail}, ${otherEmail}))`
      const signInElsewhere = async (email: string) => {
        await endSessions()
        const tab = await context.newPage()
        await stubTurnstile(tab)
        await simulateClientIp(tab)
        await tab.goto(`${item.login}?redirect=${encodeURIComponent(item.path)}`)
        await hydrated(tab)
        const signInForm = tab.getByRole('form', { name: text('auth_sign_in_with_password') })
        await signInForm.getByLabel(text('auth_email'), { exact: true }).fill(email)
        await signInForm.getByLabel(text('auth_password'), { exact: true }).fill(PASSWORD)
        await signInForm.getByRole('button', { name: text('auth_sign_in'), exact: true }).click()
        await tab.waitForURL((target) => target.pathname === item.path, { timeout: 60_000 })
        await tab.close()
      }

      // 已登录账号 A 已有 500 积分（>= 详批所需积分），无需拦截报价，直接走真实 getReadingOffer / checkReadingOffer
      await page.goto(url)
      await hydrated(page)
      const unlockCard = page.getByTestId('reading-unlock')
      const unlockBtn = page.getByTestId('reading-unlock-button')
      const askAi = page.getByTestId('ask-ai-entry')
      const askAiBtn = page.getByTestId('ask-ai-button')
      await expect(unlockBtn).toBeVisible()
      await expect(askAiBtn).toBeVisible()
      const resultNode = page.locator(item.result)
      const inputNode = page.locator(item.input).first()
      const snapshot = { result: await resultNode.innerText(), input: await inputNode.inputValue() }

      // 记录已登录页操作期间是否有任何 /login 跳转或出生信息片段泄露
      let watchLeaks = true
      page.on('request', (request) => {
        if (!watchLeaks) return
        const { pathname } = new URL(request.url())
        if (pathname.endsWith('/login')) loginRedirects.push(request.url())
        if (
          (pathname.startsWith('/api/auth/') || pathname.endsWith('/login')) &&
          `${request.url()}${request.postData() ?? ''}`.includes(fragment)
        )
          fragmentLeaks.push(pathname)
      })

      // 另一标签页切语言 Cookie，验证旧页提示仍锁在原语言
      await context.addCookies([
        { name: 'PARAGLIDE_LOCALE', value: item.otherLocale, url: origin.origin },
      ])

      // 1) 封禁
      await sql`update "user" set banned = true where email = ${ownerEmail}`
      await unlockBtn.click()
      await expect(unlockCard.getByRole('alert')).toHaveText(text('account_errors_user_banned'))
      await askAiBtn.click()
      await expect(askAi.getByRole('alert')).toHaveText(text('account_errors_user_banned'))
      await expect(page).toHaveURL(url)
      await sql`update "user" set banned = false where email = ${ownerEmail}`

      // 2) 会话失效
      await endSessions()
      await unlockBtn.click()
      await expect(unlockCard.getByRole('alert')).toHaveText(
        text('account_errors_session_required'),
      )
      await askAiBtn.click()
      await expect(askAi.getByRole('alert')).toHaveText(text('account_errors_session_required'))
      await expect(page).toHaveURL(url)

      // 3) 换号 B
      watchLeaks = false
      await signInElsewhere(otherEmail)
      watchLeaks = true
      const switchConflict = page.waitForResponse((res) => res.status() === 409)
      await unlockBtn.click()
      await switchConflict
      await expect(unlockCard.getByRole('alert')).toHaveText(
        text('account_errors_account_switched'),
      )
      const askConflict = page.waitForResponse((res) => res.status() === 409)
      await askAiBtn.click()
      await askConflict
      await expect(askAi.getByRole('alert')).toHaveText(text('account_errors_account_switched'))
      await expect(page).toHaveURL(url)
      expect({ result: await resultNode.innerText(), input: await inputNode.inputValue() }).toEqual(
        snapshot,
      )
      expect(loginRedirects).toEqual([])
      expect(fragmentLeaks).toEqual([])

      // 4) 访客打开旧页，另一标签页登已验证老号 B，回旧页点解锁/问 AI 及支付回跳中途换号 →
      //    均拦截提示刷新，且 B 每日积分领取记录为 0、余额不变（在 localhost 西方站验证，避免 route.fetch 经系统代理访问 *.localhost）
      if (item.site === 'west') {
        const visitorCtx = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
        try {
          const visitor = await visitorCtx.newPage()
          await stubTurnstile(visitor)
          await simulateClientIp(visitor)
          await visitor.route('**/_serverFn/**', async (route) => {
            const req = route.request()
            if (req.method() !== 'GET' || !serverFnId(req.url()).includes('getReadingOffer'))
              return route.continue()
            const res = await route.fetch()
            const body = await res.json()
            const envelope = serializer.fromCrossJSON(body, { refs: new Map() })
            const result = envelope.result as { packs?: unknown[]; available?: boolean } | undefined
            if (!result || !('packs' in result) || !result.available)
              return route.fulfill({ response: res, json: body })
            result.packs = [
              {
                planPriceId: PACK_PRICE,
                provider: 'stripe',
                credits: 50,
                amount: 299,
                currency: 'USD',
              },
            ]
            await route.fulfill({
              status: res.status(),
              headers: { 'content-type': 'application/json', 'x-tss-serialized': 'true' },
              body: JSON.stringify(
                await serializer.toCrossJSONAsync(envelope, { refs: new Map() }),
              ),
            })
          })
          await visitor.goto(url)
          await hydrated(visitor)
          await expect(visitor.getByTestId('reading-unlock-button')).toBeVisible()
          const tab = await visitorCtx.newPage()
          await stubTurnstile(tab)
          await simulateClientIp(tab)
          await tab.goto(`${item.login}?redirect=${encodeURIComponent(item.path)}`)
          await hydrated(tab)
          const form2 = tab.getByRole('form', { name: text('auth_sign_in_with_password') })
          await form2.getByLabel(text('auth_email'), { exact: true }).fill(otherEmail)
          await form2.getByLabel(text('auth_password'), { exact: true }).fill(PASSWORD)
          await form2.getByRole('button', { name: text('auth_sign_in'), exact: true }).click()
          await tab.waitForURL((target) => target.pathname === item.path, { timeout: 60_000 })
          await tab.close()

          // 将 B 标为已验证邮箱：若点击旧访客页或支付回跳走公开报价，服务端会替 B 领取 5 每日积分并令余额变 505
          await sql`update "user" set email_verified = true where email = ${otherEmail}`

          const guestConflict = visitor.waitForResponse(
            (res) => res.status() === 409 && serverFnId(res.url()).includes('checkGuestUnlock'),
          )
          await visitor.getByTestId('reading-unlock-button').click()
          await guestConflict
          await expect(visitor.getByTestId('reading-unlock').getByRole('alert')).toHaveText(
            text('account_errors_account_switched'),
          )
          await expect(visitor).toHaveURL(url)

          const guestAskConflict = visitor.waitForResponse(
            (res) =>
              res.status() === 409 && serverFnId(res.url()).includes('createChatContextLink'),
          )
          await visitor.getByTestId('ask-ai-button').click()
          await guestAskConflict
          await expect(visitor.getByTestId('ask-ai-entry').getByRole('alert')).toHaveText(
            text('account_errors_account_switched'),
          )

          // 5) 支付回跳中途换号（发起账号 A，回到工具页时 Cookie 已是已验证账号 B）：
          //    首查与挂载全部走 checkReadingOffer，409 留页提示、不显示 A 的结果、清续跑，绝不替 B 领每日积分
          const returnToken = await signUnlockToken(authSecret(), {
            kind: item.kind,
            share: item.share,
            returnTo: item.path,
          })
          await visitor.evaluate(
            (record) =>
              window.sessionStorage.setItem(
                `xuanxue.unlock-return.${record.id}`,
                JSON.stringify(record),
              ),
            {
              id: 'left-by-owner',
              target: 'reading',
              kind: item.kind,
              path: item.path,
              token: returnToken,
              userId: ownerActor.userId,
              expiresAt: Date.now() + 30 * 60_000,
              share: item.share,
              input: { year: 1987, month: 11, day: 29 },
            },
          )
          const returnConflict = visitor.waitForResponse(
            (res) => res.status() === 409 && serverFnId(res.url()).includes('checkReadingOffer'),
          )
          await visitor.goto(
            `${origin.origin}${item.path}?unlock=${encodeURIComponent(returnToken)}&checkout=success`,
          )
          await returnConflict
          await expect(visitor.getByTestId('reading-unlock').getByRole('alert')).toHaveText(
            text('account_errors_account_switched'),
          )
          // 换了账号：不带出 A 填的出生日期与结果，暂存的内容已删（事项 391 复审）
          // 页面本来就有样例结果，所以比对内容而不是有没有结果
          expect(await visitor.locator(item.input).first().inputValue()).not.toBe(snapshot.input)
          expect(await visitor.locator(item.result).innerText()).not.toBe(snapshot.result)
          expect(
            await visitor.evaluate(() =>
              Object.keys(window.sessionStorage).filter((key) => key.includes('unlock-return')),
            ),
          ).toEqual([])
          await visitor.unrouteAll({ behavior: 'ignoreErrors' })
        } finally {
          await visitorCtx.close()
        }
      }

      // 核对新账号 B 数据库零扣分、零每日积分领取、零报告、零对话
      const [check] = await sql<
        {
          credits: number
          dailyGrants: number
          readings: number
          conversations: number
        }[]
      >`
        select
          coalesce((select sum(remaining)::int from credit_grant where workspace_id = ${otherActor.workspaceId}), 0) as credits,
          (select count(*)::int from credit_grant where workspace_id = ${otherActor.workspaceId} and source = 'daily') as "dailyGrants",
          (select count(*)::int from reading where workspace_id = ${otherActor.workspaceId}) as readings,
          (select count(*)::int from ai_conversation where workspace_id = ${otherActor.workspaceId}) as conversations`
      expect(check).toEqual({ credits: 500, dailyGrants: 0, readings: 0, conversations: 0 })
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await sql.end()
      await context.close()
    }
  })

test('应用区旧页换号与切语言：删报告、对话列表与对话页出错提示完整且不卡死', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000)
  const origin = new URL(baseURL ?? 'http://localhost:3000')
  origin.hostname = 'east.localhost'
  const context = await browser.newContext({ baseURL: origin.origin, locale: 'en-US' })
  const sql = fixtureDb()
  const pageLocale = 'zh-Hans'
  const text = (key: string) => message(key, pageLocale)

  const readingsPage = await context.newPage()
  const chatsPage = await context.newPage()
  const chatDetailPage = await context.newPage()
  const otherTab = await context.newPage()

  try {
    for (const p of [readingsPage, chatsPage, chatDetailPage, otherTab]) {
      await stubTurnstile(p)
      await simulateClientIp(p)
    }
    await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: pageLocale, url: origin.origin }])
    await readingsPage.goto('/privacy')
    const emailA = await signUp(readingsPage, 'app-a')
    const actorA = await grantCredits(emailA, 200)

    const readingId = newId()
    const conversationId = newId()
    const seededModel = await seedChatModel(actorA.slug)
    try {
      await sql`insert into reading (id, workspace_id, user_id, kind, input_hash, input, locale,
          engine_version, prompt_version, model_key, credits, status, content)
        values (${readingId}, ${actorA.workspaceId}, ${actorA.userId}, 'bazi-full', ${newId()}, '{}'::jsonb,
          'zh-Hans', 'bazi@1', 'bazi-full.v4', ${MODEL_KEY}, 10, 'ready', '## 总论\n\n测试正文')`
      await sql`insert into ai_conversation (id, workspace_id, user_id, title, model_key)
        values (${conversationId}, ${actorA.workspaceId}, ${actorA.userId}, '旧对话', ${seededModel.key})`

      // 打开 A 的三个应用页
      await readingsPage.goto(`/app/${actorA.slug}/readings`)
      await hydrated(readingsPage)
      await expect(readingsPage.getByTestId('readings-list')).toBeVisible()

      await chatsPage.goto(`/app/${actorA.slug}/chat`)
      await hydrated(chatsPage)
      await expect(chatsPage.getByRole('button', { name: text('ai_chat_new_chat') })).toBeEnabled()

      await chatDetailPage.goto(`/app/${actorA.slug}/chat/${conversationId}`)
      await hydrated(chatDetailPage)
      await expect(
        chatDetailPage.getByRole('textbox', { name: text('chat_ui_message') }),
      ).toBeEnabled()

      // 另一标签页切语言为 en 并注册登录 B
      await context.addCookies([{ name: 'PARAGLIDE_LOCALE', value: 'en', url: origin.origin }])
      await otherTab.goto('/privacy')
      const emailB = await signUp(otherTab, 'app-b')
      const actorB = await actor(emailB)

      // 1) 报告列表删除报告：409 换号提示 zh-Hans，条目保留且按钮可用
      const readingDeleteBtn = () =>
        readingsPage.locator(`[data-reading-id="${readingId}"] button`).last()
      const deleteConflict = readingsPage.waitForResponse((res) => res.status() === 409)
      await readingDeleteBtn().click()
      await readingsPage.getByRole('alertdialog').getByRole('button').last().click()
      await deleteConflict
      await expect(readingsPage.getByRole('alert')).toHaveText(
        text('account_errors_account_switched'),
      )
      await expect(readingsPage.locator(`[data-reading-id="${readingId}"]`)).toBeVisible()

      // 1b) 报告列表删除报告遇到 500：显示 readings_delete_failed（zh-Hans）且按钮不卡死
      await readingsPage.route('**/_serverFn/**', (route) => {
        if (route.request().method() === 'POST') return route.fulfill({ status: 500, body: '{}' })
        return route.continue()
      })
      await readingDeleteBtn().click()
      await readingsPage.getByRole('alertdialog').getByRole('button').last().click()
      await expect(readingsPage.getByRole('alert')).toHaveText(text('readings_delete_failed'))
      await expect(readingDeleteBtn()).toBeEnabled()
      await readingsPage.unrouteAll({ behavior: 'ignoreErrors' })

      // 2) 对话列表新建、改名与归档：均 409 换号提示 zh-Hans 且按钮恢复可点
      const listNewConflict = chatsPage.waitForResponse((res) => res.status() === 409)
      await chatsPage.getByRole('button', { name: text('ai_chat_new_chat') }).click()
      await listNewConflict
      await expect(chatsPage.getByRole('alert')).toHaveText(text('account_errors_account_switched'))
      await expect(chatsPage.locator('main button').first()).toBeEnabled()

      await chatsPage.locator('main li button').first().click()
      await chatsPage.locator(`#title-${conversationId}`).fill('换号改名')
      const listRenameConflict = chatsPage.waitForResponse((res) => res.status() === 409)
      await chatsPage.locator('main li form button[type="submit"]').click()
      await listRenameConflict
      await expect(chatsPage.getByRole('alert')).toHaveText(text('account_errors_account_switched'))
      await chatsPage.locator('main li form button[type="button"]').click()

      const archiveBtn = chatsPage.locator('main li button').last()
      const listArchiveConflict = chatsPage.waitForResponse((res) => res.status() === 409)
      await archiveBtn.click()
      await listArchiveConflict
      await expect(chatsPage.getByRole('alert')).toHaveText(text('account_errors_account_switched'))
      await expect(archiveBtn).toBeEnabled()

      // 3) 对话页发消息：POST /api/ai/chat 409 换号，留页保留草稿并按初始语言提示
      const chatInput = chatDetailPage.locator('textarea')
      await chatInput.fill('不要丢失这段草稿')
      const chatSendConflict = chatDetailPage.waitForResponse(
        (res) => res.url().endsWith('/api/ai/chat') && res.status() === 409,
      )
      await chatInput.press('Enter')
      await chatSendConflict
      await expect(chatDetailPage.getByRole('alert')).toContainText(
        text('account_errors_account_switched'),
      )
      await expect(chatInput).toHaveValue('不要丢失这段草稿')

      // 核对 A 报告仍在、B 没有任何写入
      const [dbCheck] = await sql<{ aReadings: number; bConversations: number }[]>`
        select
          (select count(*)::int from reading where id = ${readingId}) as "aReadings",
          (select count(*)::int from ai_conversation where workspace_id = ${actorB.workspaceId}) as "bConversations"`
      expect(dbCheck).toEqual({ aReadings: 1, bConversations: 0 })
    } finally {
      await removeModel(seededModel.modelId)
    }
  } finally {
    await sql.end()
    await context.close()
  }
})
