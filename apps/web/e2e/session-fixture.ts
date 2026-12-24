import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { BrowserContext } from '@playwright/test'
import { ensurePersonalWorkspace } from '@xuanxue/auth'
import { grant } from '@xuanxue/credits'
import { createDb, session, user } from '@xuanxue/db'
import { newId } from '@xuanxue/shared'
import { smokeDatabaseUrl } from './smoke-setup.ts'

/**
 * 不经注册页、不调用外部人机验证，直接在隔离库里建好「已登录、有积分」的访客：
 * 用户、个人空间、积分与会话写库，会话 Cookie 按 Better Auth 的方式签名（HMAC-SHA256，`token.签名` 再 URL 编码）。
 * 签名密钥读本地 apps/web/.dev.vars（CI 由 prepare-local-tests 生成），只在测试进程内使用，不输出。
 * 只用于冒烟等只关心「已登录访客」行为的用例；注册流程本身由 auth.spec 等覆盖。
 */
export async function signedInVisitor(
  context: BrowserContext,
  origin: string,
  {
    credits = 0,
    site = 'west' as 'east' | 'west',
    name = 'Fixture Visitor',
    /** 会话就是刚才登录的：第一次读余额会等注册赠送与每日积分到账 */
    justSignedIn = false,
  } = {},
) {
  const db = createDb({ connectionString: smokeDatabaseUrl() })
  try {
    const id = newId()
    // 登录与资料更新都放在昨天：刚登录的已验证账户一读余额就会自动补发注册积分（signup-settle.server.ts），积分数就不是这里给的了
    const signedInAt = new Date(Date.now() - (justSignedIn ? 0 : 24 * 60 * 60 * 1000))
    const email = `fixture-${id}@example.com`
    await db
      .insert(user)
      .values({ id, name, email, emailVerified: true, site, updatedAt: signedInAt })
    const workspace = await ensurePersonalWorkspace(db, { id })
    if (credits > 0)
      await grant(db, {
        workspaceId: workspace.id,
        source: 'purchase',
        sourceRef: `e2e-fixture:${id}`,
        amount: credits,
      })
    const token = newId().replaceAll('-', '')
    await db.insert(session).values({
      id: newId(),
      token,
      userId: id,
      activeOrganizationId: workspace.id,
      createdAt: signedInAt,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    await context.addCookies([
      { name: 'better-auth.session_token', value: await signedToken(token), url: origin },
    ])
    return { userId: id, workspaceId: workspace.id, email }
  } finally {
    await db.$client.end()
  }
}

/** 占住账户锁：发放一定办不完，像数据库很慢时那样；返回放开它的函数 */
export async function holdCredits(userId: string) {
  const db = createDb({ connectionString: smokeDatabaseUrl() })
  let release = () => {}
  let locked = () => {}
  const ready = new Promise<void>((resolve) => {
    locked = resolve
  })
  const blocker = db.$client.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${`owner:${userId}`}, 0))`
    locked()
    await new Promise<void>((resolve) => {
      release = resolve
    })
  })
  await Promise.race([ready, blocker])
  return async () => {
    release()
    await blocker
    await db.$client.end()
  }
}

export async function signedToken(token: string) {
  const vars = readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8')
  const secret = vars.match(/^BETTER_AUTH_SECRET=(.+)$/m)?.[1]?.trim()
  if (!secret) throw new Error('apps/web/.dev.vars 缺少 BETTER_AUTH_SECRET')
  const key = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(token))
  return encodeURIComponent(`${token}.${Buffer.from(signature).toString('base64')}`)
}
