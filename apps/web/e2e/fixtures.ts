import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { expect, type Page } from '@playwright/test'
import type { Database } from '@xuanxue/db'
import { DEFAULT_FREE_FEATURES } from '@xuanxue/entitlements'
import { newId } from '@xuanxue/shared'
import { loadEnv } from 'vite'

/**
 * 等待客户端水合完成：根布局的 effect 在整棵树水合后给 <html> 写入 data-hydrated（root-document.tsx）。
 * 角标、按钮可用状态、对话记录等只在水合后出现；CI 的 dev 服务器水合需 4–6 秒，超过默认 5 秒的
 * 断言超时（#391）。goto / reload 后、断言这类状态前调用。
 */
export async function hydrated(page: Page) {
  await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout: 30_000 })
}

export const PASSWORD = 'correct-horse-battery'
export const APP_URL = /\/app\/u-[a-z0-9]+\/?$/
/**
 * 登录或注册成功后的默认去向：站点首页（specs/user-auth「登录后的去向」）。
 * 东方站的根路径按浏览器语言 302 到语言首页（/zh-hant、/zh-hans、/ko），因此允许这三个前缀。
 */
export const HOME_URL = /^https?:\/\/[^/]+(?:\/(?:zh-hant|zh-hans|ko))?\/?$/
const env = loadEnv('worktree', fileURLToPath(new URL('../../../', import.meta.url)), '')
const require = createRequire(new URL('../../../packages/db/package.json', import.meta.url))
// Never fall back to a shared checkout database.
// jsonb 参数用 sql.json(x)：裸 postgres.js 客户端会把 JSON.stringify(x)::jsonb 再编码一次，存成 JSON 字符串。
// drizzle()/createDb() 会把所传客户端的 json 序列化改成直通，之后 sql.json 报错；需要 drizzle 时另开一个客户端。
export function fixtureDb() {
  if (!env.DATABASE_URL || !new URL(env.DATABASE_URL).pathname.startsWith('/xuanxue_wt_'))
    throw new Error('E2E fixtures require an isolated worktree DATABASE_URL')
  const postgres = require('postgres') as (
    url: string,
    options: { max: number },
  ) => Database['$client']
  return postgres(env.DATABASE_URL, { max: 1 })
}
/** 写入模板示例套餐与积分包（与 `pnpm billing:seed` 相同，可重复执行）；定价页只展示积分包 */
export async function seedBillingCatalog() {
  // fixtureDb 校验这是隔离的 worktree 库，不写共享库
  await fixtureDb().end()
  const { createDb } = await import('@xuanxue/db')
  const { seedCatalog } = await import('@xuanxue/billing')
  const db = createDb({ connectionString: env.DATABASE_URL as string })
  try {
    await seedCatalog(db)
  } finally {
    await db.$client.end()
  }
}
/** Paid-period fixture admits members without contacting a payment platform. */
export async function seedWorkspaceSeats(slug: string) {
  const sql = fixtureDb()
  try {
    const [workspace] = await sql`select id from organization where slug=${slug}`
    if (!workspace) throw new Error('Workspace fixture is missing')
    const planId = newId()
    const priceId = newId()
    await sql`insert into plan (id,key,name,type,credits,features,sort,active)
      values (${planId},${`e2e-seats-${planId}`},'E2E seats','subscription',0,
        ${sql.json({ ...DEFAULT_FREE_FEATURES, maxSeats: 5 })},1000,false)`
    await sql`insert into plan_price (id,plan_id,provider,provider_price_id,interval,amount,currency,active)
      values (${priceId},${planId},'stripe',${`e2e:${priceId}`},'month',0,'usd',false)`
    // A canceled subscription still carries its paid period; deletion needs no remote call.
    await sql`insert into subscription (id,workspace_id,plan_id,plan_price_id,provider,
      provider_subscription_id,status,current_period_start,current_period_end,
      cancel_at_period_end,canceled_at,last_event_at)
      values (${newId()},${workspace.id},${planId},${priceId},'stripe',${`e2e:${planId}`},
        'canceled',now(),now()+interval '1 day',true,now(),now())`
  } finally {
    await sql.end()
  }
}

/** 认证表单的可访问名称；东方站无前缀认证页跳到繁体中文（features/i18n/auth-locale.ts），用 zh-Hant 文案 */
export const AUTH_FORM_COPY = {
  en: {
    registerForm: 'Create an account',
    registerButton: 'Create account',
    name: 'Name',
    email: 'Email',
    password: 'Password',
    signInForm: 'Sign in with password',
    signInButton: 'Sign in',
  },
  'zh-Hant': {
    registerForm: '建立帳號',
    registerButton: '建立帳號',
    name: '姓名',
    email: '電子郵件',
    password: '密碼',
    signInForm: '使用密碼登入',
    signInButton: '登入',
  },
} as const
type AuthFormCopy = (typeof AUTH_FORM_COPY)[keyof typeof AUTH_FORM_COPY]

export async function register(
  page: Page,
  email: string,
  name = 'Workspace Owner',
  copy: AuthFormCopy = AUTH_FORM_COPY.en,
) {
  await page.goto('/register')
  const form = page.getByRole('form', { name: copy.registerForm })
  await form.getByLabel(copy.name, { exact: true }).fill(name)
  await form.getByLabel(copy.email, { exact: true }).fill(email)
  await form.getByLabel(copy.password, { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: copy.registerButton }).click()
  // 注册接口要做密码哈希并创建个人空间，dev server 在并行负载下常超过默认 5 秒（模板 0.3.1）
  await expect(page).toHaveURL(HOME_URL, { timeout: 15_000 })
  await page.goto('/app')
  await expect(page).toHaveURL(APP_URL)
}
export async function login(
  page: Page,
  email: string,
  path = '/login',
  copy: AuthFormCopy = AUTH_FORM_COPY.en,
) {
  await page.goto(path)
  const form = page.getByRole('form', { name: copy.signInForm })
  await form.getByLabel(copy.email, { exact: true }).fill(email)
  await form.getByLabel(copy.password, { exact: true }).fill(PASSWORD)
  await form.getByRole('button', { name: copy.signInButton, exact: true }).click()
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/)
  // 直接登录的默认去向是首页；需要空间页的用例显式进入 /app
  if (path === '/login') {
    await page.goto('/app')
    await expect(page).toHaveURL(APP_URL)
  }
}
/** Local workerd honors this header; separate simulated clients retain real 10/min limits. */
export async function simulateClientIp(page: Page) {
  await page.context().setExtraHTTPHeaders({
    'cf-connecting-ip': `192.0.2.${1 + Math.floor(Math.random() * 254)}`,
  })
}

export async function verifyInvitation(
  page: Page,
  email: string,
  id: string,
  workspaceName: string,
) {
  await expect(page.getByText(workspaceName, { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Accept invitation', exact: true })).toHaveCount(0)
  const request = page.waitForRequest('**/api/auth/send-verification-email')
  await page.getByRole('button', { name: 'Send verification email' }).click()
  expect((await request).postDataJSON()).toEqual({
    email,
    callbackURL: `/accept-invitation?id=${id}`,
  })
  await expect(
    page.getByText('Verification email sent. Check your inbox and open the link.'),
  ).toBeVisible()
  await page.goto(await emailLink(email))
  await expect(page).toHaveURL(new RegExp(`/accept-invitation\\?id=${id}$`))
  await expect(
    page.getByText(`You are invited to ${workspaceName}`, { exact: false }),
  ).toBeVisible()
}

export async function loginOtp(page: Page, email: string, path = '/login') {
  await page.goto(path)
  await page.getByRole('button', { name: 'Sign in with email code' }).click()
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page.getByLabel('Verification code')).toBeVisible()
  await page.getByLabel('Verification code').fill(await emailCode(email))
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/)
  // 直接登录的默认去向是首页；需要空间页的用例显式进入 /app
  if (path === '/login') {
    await page.goto('/app')
    await expect(page).toHaveURL(APP_URL)
  }
}
/**
 * Auth emails printed by the local-development logger. The dev server may colorize
 * `console.log` output (util.inspect colors, FORCE_COLOR), so ANSI sequences are stripped
 * before matching regardless of the environment.
 */
function authEmails() {
  const log = readFileSync(process.env.E2E_AUTH_LOG ?? '/tmp/p1-phase-e2e-auth.log', 'utf8')
  return stripVTControlCharacters(log).match(/\[dev\] auth email \{[\s\S]*?\n\}/g) ?? []
}

/** Consume only the existing local-development email logger, never forge a token. */
export async function emailLink(email: string, type = 'verify-email') {
  let link = ''
  await expect
    .poll(() => {
      const message = authEmails().findLast(
        (entry) => entry.includes(email) && entry.includes(type),
      )
      link = message?.match(/url: ['"]([^'"]+)['"]/)?.[1] ?? ''
      return link
    })
    .not.toBe('')
  return link
}

/**
 * Marks every current session of an admin as re-verified (admin_step_up), for specs that exercise
 * sensitive admin actions but not the step-up dialog itself (admin-step-up.spec.ts covers that).
 */
export async function grantStepUp(sql: Database['$client'], userId: string) {
  await sql`insert into admin_step_up (session_id, user_id, method, verified_at, expires_at)
    select id, user_id, 'password', now(), now() + interval '60 minutes' from session where user_id=${userId}
    on conflict (session_id) do update set verified_at=excluded.verified_at, expires_at=excluded.expires_at`
}

/** Admin step-up email code from the local-development email logger. */
export async function stepUpCode(email: string, after = 0) {
  let code = ''
  await expect
    .poll(() => {
      const message = authEmails()
        .slice(after)
        .findLast((entry) => entry.includes(email) && entry.includes('admin-step-up-code'))
      code = message?.match(/otp: ['"](\d{6})['"]/)?.[1] ?? ''
      return code
    })
    .not.toBe('')
  return code
}

/** Number of logged auth emails so far; pass to stepUpCode to ignore earlier codes. */
export const authEmailCount = () => authEmails().length

export async function emailCode(email: string) {
  let code = ''
  await expect
    .poll(() => {
      const message = authEmails().findLast(
        (entry) => entry.includes(email) && entry.includes('otp'),
      )
      code = message?.match(/otp: ['"](\d{6})['"]/)?.[1] ?? ''
      return code
    })
    .not.toBe('')
  return code
}
