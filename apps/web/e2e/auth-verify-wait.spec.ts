import { expect, type Page, test } from '@playwright/test'
import { hydrated, message } from './fixtures.ts'
import { collectHydrationErrors } from './hydration-errors.ts'
import { stubTurnstile, turnstileEvent } from './turnstile.ts'

/**
 * 登录类页面不等人机验证就能点提交：没有令牌不发请求，通过后自动提交一次；改内容、换方式、返回、离开都取消。
 * 认证接口一律由用例应答，不写库。先后顺序与计时的细节在 use-auth-request.test.tsx。
 */
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js*'

/** 拦下认证的写请求并记录令牌；一律回错误，停在原页面 */
async function captureAuth(page: Page) {
  const sent: { path: string; token: string | undefined }[] = []
  await page.route('**/api/auth/**', (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.fallback()
    sent.push({
      path: new URL(request.url()).pathname.replace('/api/auth', ''),
      token: request.headers()['x-turnstile-token'],
    })
    return route.fulfill({ status: 401, json: { code: 'INVALID_EMAIL_OR_PASSWORD', message: '' } })
  })
  return sent
}

const button = (page: Page, key: string) => page.getByRole('button', { name: message(key) })
const verifying = (page: Page) => button(page, 'auth_verifying')

async function fillSignIn(page: Page) {
  await page.goto('/login')
  await hydrated(page)
  await page.getByLabel(message('auth_email'), { exact: true }).fill('reader@example.test')
  await page.getByLabel(message('auth_password'), { exact: true }).fill('correct-horse-battery')
}
const signIn = (page: Page) =>
  page.locator('form').getByRole('button', { name: message('auth_sign_in'), exact: true })

for (const [path, action] of [
  ['/login', '/sign-in/email'],
  ['/register', '/sign-up/email'],
  ['/forgot-password', '/request-password-reset'],
] as const)
  test(`${path}：HTML 里就预下载验证脚本，点提交先验证，通过后只发一次`, async ({
    page,
    request,
  }) => {
    const html = await (await request.get(path)).text()
    expect(html).toMatch(/<link[^>]+rel="preload"[^>]+challenges\.cloudflare\.com/)
    // 服务端给出的按钮不写「正在验证」，与水合后的初始状态一致
    expect(html).not.toContain(message('auth_verifying'))
    await stubTurnstile(page, { manual: true })
    const errors = collectHydrationErrors(page)
    const sent = await captureAuth(page)
    await page.goto(path)
    await hydrated(page)
    const form = page.locator('form')
    for (const [key, value] of [
      ['auth_name', 'Reader'],
      ['auth_email', 'reader@example.test'],
      ['auth_password', 'correct-horse-battery'],
    ] as const) {
      const field = form.getByLabel(message(key), { exact: true })
      if (await field.count()) await field.fill(value)
    }
    await form.locator('button[type="submit"]').click()
    await expect(verifying(page)).toBeDisabled()
    await expect(form.getByRole('status')).toHaveText(message('auth_verifying'))
    expect(sent).toEqual([])
    await turnstileEvent(page, 'callback', 'first')
    await expect(form.locator('button[type="submit"]')).toBeEnabled()
    await turnstileEvent(page, 'callback', 'second')
    await page.waitForTimeout(300)
    expect(sent).toEqual([{ path: action, token: 'first' }])
    expect(errors).toEqual([])
  })

test('回车加连点只发一次；填写有误时不进入验证', async ({ page }) => {
  await stubTurnstile(page, { manual: true })
  const sent = await captureAuth(page)
  await page.goto('/login')
  await hydrated(page)
  await signIn(page).click()
  await expect(page.locator('form [aria-invalid="true"]').first()).toBeVisible()
  await expect(verifying(page)).toHaveCount(0)
  await fillSignIn(page)
  // 同一刻的回车与两次点击
  await page.locator('form').evaluate((form: HTMLFormElement) => {
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    form.requestSubmit()
    submit?.click()
    submit?.click()
  })
  await expect(verifying(page)).toBeDisabled()
  await turnstileEvent(page, 'callback', 'first')
  await expect(signIn(page)).toBeEnabled()
  await turnstileEvent(page, 'callback', 'second')
  await page.waitForTimeout(300)
  expect(sent).toEqual([{ path: '/sign-in/email', token: 'first' }])
})

test('等待中改内容、换登录方式、返回上一步、离开再后退：都不再自动提交', async ({ page }) => {
  await stubTurnstile(page, { manual: true })
  const sent = await captureAuth(page)
  await fillSignIn(page)
  await signIn(page).click()
  await expect(verifying(page)).toBeVisible()
  await page.getByLabel(message('auth_password'), { exact: true }).press('a')
  await expect(signIn(page)).toBeEnabled()
  await turnstileEvent(page, 'callback')
  await turnstileEvent(page, 'expired-callback')

  await signIn(page).click()
  await expect(verifying(page)).toBeVisible()
  await button(page, 'auth_sign_in_with_email_code').click()
  await expect(button(page, 'auth_send_code')).toBeEnabled()
  await turnstileEvent(page, 'callback')

  await fillSignIn(page)
  await signIn(page).click()
  await expect(verifying(page)).toBeVisible()
  await page.getByRole('link', { name: message('auth_forgot_password') }).click()
  await expect(page).toHaveURL(/forgot-password/)
  await turnstileEvent(page, 'callback')
  await page.goBack()
  await expect(signIn(page)).toBeEnabled()
  await turnstileEvent(page, 'callback')
  await page.waitForTimeout(300)
  expect(sent).toEqual([])
})

test('没有输入事件的填入：点击前发屏幕上的内容，等待中改掉就取消', async ({ page }) => {
  await stubTurnstile(page, { manual: true })
  const bodies: unknown[] = []
  await captureAuth(page)
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/auth/'))
      bodies.push(request.postDataJSON().email)
  })
  await fillSignIn(page)
  const email = page.getByLabel(message('auth_email'), { exact: true })
  // 与浏览器自己填入一样：值变了，React 不知道，也没有事件
  const fillSilently = (value: string) =>
    email.evaluate((input, next) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, next)
    }, value)
  const click = () =>
    page
      .locator('form button[type="submit"]')
      .evaluate((submit) => (submit as HTMLButtonElement).click())
  await fillSilently('before@example.test')
  await click()
  await expect(verifying(page)).toBeVisible()
  await fillSilently('during@example.test')
  await turnstileEvent(page, 'callback', 'first')
  await expect(signIn(page)).toBeEnabled()
  await expect(email).toHaveValue('during@example.test')
  expect(bodies).toEqual([])
  await fillSilently('again@example.test')
  await click()
  await expect.poll(() => bodies).toEqual(['again@example.test'])
})

test('脚本被拦截：按钮恢复、内容还在；放行后再点就能提交，不用刷新', async ({ page }) => {
  await page.route(SCRIPT, (route) => route.abort())
  const sent = await captureAuth(page)
  await fillSignIn(page)
  const failed = page.locator('form').getByText(message('auth_error_turnstile_failed'))
  await expect(failed).toBeVisible()
  await signIn(page).click()
  await expect(signIn(page)).toBeEnabled()
  await expect(failed).toBeVisible()
  expect(sent).toEqual([])
  await expect(page.getByLabel(message('auth_password'), { exact: true })).toHaveValue(
    'correct-horse-battery',
  )
  await page.unroute(SCRIPT)
  await stubTurnstile(page)
  await signIn(page).click()
  await expect.poll(() => sent.length).toBe(1)
  expect(sent[0]?.token).toBeTruthy()
})

test('慢网：脚本一直没下载完时，到时限恢复按钮并提示，脚本到了再点照常提交', async ({ page }) => {
  await page.clock.install()
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await stubTurnstile(page)
  await page.route(SCRIPT, async (route) => {
    await held
    await route.fallback()
  })
  const sent = await captureAuth(page)
  await page.goto('/login', { waitUntil: 'commit' })
  await hydrated(page)
  await page.getByLabel(message('auth_email'), { exact: true }).fill('reader@example.test')
  await page.getByLabel(message('auth_password'), { exact: true }).fill('correct-horse-battery')
  await signIn(page).click()
  await expect(verifying(page)).toBeVisible()
  await page.clock.fastForward(21_000)
  await expect(page.getByText(message('auth_error_turnstile_slow'))).toBeVisible()
  await expect(signIn(page)).toBeEnabled()
  expect(sent).toEqual([])
  await signIn(page).click()
  release()
  await expect.poll(() => sent.length).toBe(1)
})
