import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import templateConfig from '../../../template.config.ts'
import {
  newConversation,
  removeModel,
  STREAM_HEADERS,
  seedChatModel,
  slugOf,
  UUID,
  uiStream,
} from './chat-fixtures.ts'
import { fillDate } from './date-field.ts'
import {
  message as copy,
  fixtureDb,
  login,
  PASSWORD,
  register,
  simulateClientIp,
} from './fixtures.ts'
import { chooseOption } from './select.ts'
import { stubTurnstile } from './turnstile.ts'

test.skip(!templateConfig.ai.text.enabled, 'AI text chat is disabled')

// 对话列表与对话页（tasks.md 3.1）。本地没有真实模型：发送消息时拦截 POST /api/ai/chat，
// 返回模拟的 UI message 流或错误码；停止接口（p3-chat-edge 实现）同样在测试中拦截。

test.beforeEach(async ({ page }) => {
  await simulateClientIp(page)
  await stubTurnstile(page)
})

test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    await page.screenshot({ path: info.outputPath('failure.png'), fullPage: true })
  }
})

test('creates, renames and archives own conversations', async ({ page }) => {
  test.setTimeout(150_000)
  const email = `chat-list-${randomUUID()}@example.com`
  await register(page, email)
  const slug = slugOf(page)
  const model = await seedChatModel(slug)
  try {
    // 空间有可用模型后导航才显示对话入口（specs/ai-chat「无可用模型时隐藏对话入口」）
    const nav = page.locator('aside').getByRole('link', { name: 'Chat', exact: true })
    await expect
      .poll(
        async () => {
          await page.goto(`/app/${slug}`)
          return nav.count()
        },
        { timeout: 90_000, intervals: [2_000, 5_000] },
      )
      .toBe(1)
    await nav.click()
    await expect(page.getByText('No conversations yet.')).toBeVisible()

    // 旧令牌已全部过期，?context= 不再验签或换发，直接显示对话列表。
    await page.goto(`/app/${slug}/chat?context=retired-legacy-token`)
    await expect(page.getByRole('region', { name: 'Conversations', exact: true })).toBeVisible()
    await expect(page.getByText('No conversations yet.')).toBeVisible()

    const id = await newConversation(page, slug)
    await expect(page.getByTestId('conversation-title')).toHaveText('New chat')
    await page.getByRole('link', { name: 'All chats' }).click()

    const list = page.getByRole('region', { name: 'Conversations', exact: true })
    const row = list.getByRole('listitem', { name: 'New chat' })
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Rename' }).click()
    const rename = list.getByRole('form', { name: 'Rename New chat', exact: true })
    await expect(rename).toBeVisible()
    await rename.getByLabel('Conversation title').fill('Trip planning')
    await rename.getByRole('button', { name: 'Save', exact: true }).click()
    const renamed = list.getByRole('listitem', { name: 'Trip planning' })
    await expect(renamed).toBeVisible()

    await renamed.getByRole('button', { name: 'Archive' }).click()
    const archived = page.getByRole('region', { name: 'Archived conversations' })
    await expect(archived.getByRole('listitem', { name: 'Trip planning' })).toBeVisible()
    await expect(list.getByRole('listitem', { name: 'Trip planning' })).toHaveCount(0)

    const sql = fixtureDb()
    try {
      const [row] = await sql`select c.title, c.archived, u.email from ai_conversation c
        join "user" u on u.id = c.user_id where c.id = ${id}`
      expect(row).toMatchObject({ title: 'Trip planning', archived: true, email })
    } finally {
      await sql.end()
    }

    await archived.getByRole('button', { name: 'Unarchive' }).click()
    await expect(list.getByRole('listitem', { name: 'Trip planning' })).toBeVisible()
  } finally {
    await removeModel(model.modelId)
  }
})

test('text chat pages exclude agent conversations', async ({ page }) => {
  test.setTimeout(150_000)
  await register(page, `chat-agent-owner-${randomUUID()}@example.com`)
  const slug = slugOf(page)
  // 空间没有可用模型时对话页是「不可用」状态、不渲染列表（specs/ai-chat「无可用模型时隐藏对话入口」）；
  // 项目隔离库没有默认对话模型，与同文件其他用例一样先写入测试模型。
  // 清理分三层，各自保证执行：删会话、关连接、停用模型，前一步失败不跳过后一步
  const model = await seedChatModel(slug)
  try {
    const sql = fixtureDb()
    try {
      const chatId = newId()
      const agentId = newId()
      const archivedAgentId = newId()
      try {
        const [workspace] = await sql`select id from organization where slug = ${slug}`
        if (!workspace) throw new Error('Personal workspace missing from isolated database')
        await sql`insert into ai_conversation (id, workspace_id, user_id, title, model_key, kind, agent_id, archived)
          values
            (${chatId}, ${workspace.id}, ${workspace.id}, 'Text chat', '', 'chat', null, false),
            (${agentId}, ${workspace.id}, ${workspace.id}, 'Active agent', '', 'agent', 'assistant', false),
            (${archivedAgentId}, ${workspace.id}, ${workspace.id}, 'Archived agent', '', 'agent', 'assistant', true)`

        // 模型列表经 KV 缓存（packages/ai/src/models.ts，60 秒）：只等对话功能就绪（会话列表区出现），
        // 再单独断言写入的会话
        const conversations = page.getByRole('region', { name: 'Conversations', exact: true })
        await expect
          .poll(
            async () => {
              await page.goto(`/app/${slug}/chat`)
              return conversations.count()
            },
            { timeout: 90_000, intervals: [2_000, 5_000] },
          )
          .toBe(1)
        await expect(conversations.getByRole('listitem', { name: 'Text chat' })).toBeVisible()
        await expect(page.getByText('Active agent', { exact: true })).toHaveCount(0)
        await expect(page.getByText('Archived agent', { exact: true })).toHaveCount(0)
        const response = await page.goto(`/app/${slug}/chat/${agentId}`)
        expect(response?.status()).toBe(404)
      } finally {
        await sql`delete from ai_conversation where id in ${sql([chatId, agentId, archivedAgentId])}`
      }
    } finally {
      await sql.end()
    }
  } finally {
    await removeModel(model.modelId)
  }
})

test('missing and malformed conversation ids return 404', async ({ page }) => {
  await register(page, `chat-missing-${randomUUID()}@example.com`)
  const slug = slugOf(page)
  // 不是 UUID 的地址按不存在处理，与不存在的对话一致（不当作参数错误返回 500）
  for (const id of [newId(), 'not-a-conversation']) {
    const response = await page.goto(`/app/${slug}/chat/${id}`)
    expect(response?.status()).toBe(404)
    await expect(page.getByRole('heading', { name: 'Conversation not found' })).toBeVisible()
  }
})

test('another member of the workspace gets 404 for a conversation', async ({ page }) => {
  const ownerEmail = `chat-owner-${randomUUID()}@example.com`
  const otherEmail = `chat-other-${randomUUID()}@example.com`
  await register(page, otherEmail, 'Other Member')
  await page.context().clearCookies()
  await register(page, ownerEmail)

  // 两人同属一个团队空间；对话由 owner 创建（团队空间可能因 tenancy 设置只读，直接写库）
  const sql = fixtureDb()
  const workspaceId = randomUUID()
  const slug = `chat-team-${randomUUID().slice(0, 8)}`
  const conversationId = newId()
  try {
    const [owner] = await sql`select id from "user" where email = ${ownerEmail}`
    const [other] = await sql`select id from "user" where email = ${otherEmail}`
    if (!owner || !other) throw new Error('Registered users missing from isolated database')
    await sql`insert into organization (id, name, slug, created_at, is_personal, site)
      values (${workspaceId}, 'Chat Team', ${slug}, now(), false, 'west')`
    await sql`insert into member (id, organization_id, user_id, role, created_at) values
      (${randomUUID()}, ${workspaceId}, ${owner.id}, 'owner', now()),
      (${randomUUID()}, ${workspaceId}, ${other.id}, 'admin', now())`
    await sql`insert into ai_conversation (id, workspace_id, user_id, title, model_key)
      values (${conversationId}, ${workspaceId}, ${owner.id}, 'Owner secrets', '')`
    await sql`insert into ai_message (id, workspace_id, conversation_id, role, parts) values
      (${newId()}, ${workspaceId}, ${conversationId}, 'user', ${sql.json([{ type: 'text', text: 'private question' }])})`

    await page.goto(`/app/${slug}/chat/${conversationId}`)
    await expect(page.getByTestId('conversation-title')).toHaveText('Owner secrets')
    await expect(page.getByText('private question')).toBeVisible()

    await page.context().clearCookies()
    await login(page, otherEmail)
    const response = await page.goto(`/app/${slug}/chat/${conversationId}`)
    expect(response?.status()).toBe(404)
    await expect(page.getByRole('heading', { name: 'Conversation not found' })).toBeVisible()
    await expect(page.getByText('private question')).toHaveCount(0)
    // 团队空间没有可用模型：列表页只显示空态，不列出任何对话
    await page.goto(`/app/${slug}/chat`)
    await expect(page.getByTestId('chat-unavailable')).toBeVisible()
    await expect(page.getByText('Owner secrets')).toHaveCount(0)
  } finally {
    await sql`delete from ai_message where conversation_id = ${conversationId}`
    await sql`delete from ai_conversation where id = ${conversationId}`
    await sql`delete from member where organization_id = ${workspaceId}`
    await sql`delete from organization where id = ${workspaceId}`
    await sql.end()
  }
})

test('chat page picks a model, streams replies, stops and explains errors', async ({ page }) => {
  test.setTimeout(150_000)
  await register(page, `chat-page-${randomUUID()}@example.com`)
  const slug = slugOf(page)
  const model = await seedChatModel(slug)
  try {
    const conversationId = await newConversation(page, slug)
    // 模型列表经 KV 缓存（TTL 60 秒）：刷新直到新模型出现在选择器中
    await expect(async () => {
      await page.reload()
      const trigger = page.getByRole('combobox', { name: 'Model', exact: true })
      expect(await trigger.count()).toBe(1)
      await expect(async () => {
        if (!(await page.getByRole('listbox').isVisible())) await trigger.click({ timeout: 1_000 })
        await expect(page.getByRole('listbox')).toBeVisible({ timeout: 500 })
      }).toPass({ timeout: 10_000, intervals: [100, 250, 500] })
      expect(
        await page.locator(`[role="option"][data-value=${JSON.stringify(model.modelId)}]`).count(),
      ).toBe(1)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox')).toHaveCount(0)
      await chooseOption(trigger, { value: model.modelId })
    }).toPass({ timeout: 90_000, intervals: [2_000, 5_000] })
    // 预计消耗改用 @xuanxue/ui 的 CreditEstimate：「每条预计 · 余额」，模型名由选择器显示
    await expect(page.getByTestId('chat-cost')).toContainText(
      /^2 credits per message · Balance [\d,]+/,
    )

    // 1. 正常回复：只提交本轮用户消息，逐段渲染模拟流
    const messageId = newId()
    const bodies: unknown[] = []
    await page.route('**/api/ai/chat', async (route) => {
      bodies.push(route.request().postDataJSON())
      await route.fulfill({
        status: 200,
        headers: { ...STREAM_HEADERS, 'x-conversation-id': conversationId },
        body: uiStream(conversationId, messageId, ['Hello', ' from', ' the model']),
      })
    })
    const message = page.getByLabel('Message', { exact: true })
    await message.fill('Plan a weekend trip')
    await page.getByRole('button', { name: 'Send' }).click()
    const messages = page.getByRole('list', { name: 'Messages' })
    await expect(messages.getByRole('listitem', { name: 'You' })).toHaveText(/Plan a weekend trip/)
    await expect(messages.getByRole('listitem', { name: 'Assistant' })).toHaveText(
      /Hello from the model/,
    )
    expect(bodies).toEqual([
      {
        slug,
        modelId: model.modelId,
        conversationId,
        message: { role: 'user', parts: [{ type: 'text', text: 'Plan a weekend trip' }] },
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ])
    // 首轮完成后对话以首条消息命名
    await expect(page.getByTestId('conversation-title')).toHaveText('Plan a weekend trip')

    await message.fill('And the budget?')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(messages.getByRole('listitem', { name: 'You' })).toHaveCount(2)
    expect(bodies.at(-1)).toMatchObject({
      message: { role: 'user', parts: [{ type: 'text', text: 'And the budget?' }] },
    })
    await page.unroute('**/api/ai/chat')

    // 2. 错误码显示为可读提示
    // 提示原文按文案键取（与页面同一个键），文案改写后用例不必跟着改
    for (const [status, code, key, billing] of [
      [503, 'AI_PROVIDER_NOT_CONFIGURED', 'chat_error_ai_provider_not_configured', 0],
      [402, 'INSUFFICIENT_CREDITS', 'chat_error_insufficient_credits', 1],
      [429, 'RATE_LIMITED', 'chat_error_rate_limited', 0],
    ] as const) {
      await page.route('**/api/ai/chat', (route) =>
        route.fulfill({ status, json: { error: { code, message: code } } }),
      )
      await message.fill(`Trigger ${code}`)
      await page.getByRole('button', { name: 'Send' }).click()
      await expect(page.getByRole('alert')).toContainText(copy(key))
      await expect(page.getByRole('link', { name: 'Go to billing' })).toHaveCount(billing)
      await page.unroute('**/api/ai/chat')
    }

    // 3. 带数值的积分不足：弹出余额不足弹窗（add-ui-design-system 8.6），Esc 关闭后可再次打开并去购买
    await page.route('**/api/ai/chat', (route) =>
      route.fulfill({
        status: 402,
        json: {
          error: {
            code: 'INSUFFICIENT_CREDITS',
            message: 'Insufficient credits',
            details: { estimatedCredits: 30, availableCredits: 10 },
          },
        },
      }),
    )
    await message.fill('Trigger the credits dialog')
    await page.getByRole('button', { name: 'Send' }).click()
    const dialog = page.getByRole('dialog', { name: copy('billing_credit_guide_title') })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('30 credits')
    await expect(dialog).toContainText('10 credits')
    await expect(dialog).toContainText('20 more credits needed')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: 'Top up credits' }).click()
    await dialog.getByRole('button', { name: 'Buy credit packs' }).click()
    await expect(page).toHaveURL(new RegExp(`/app/${slug}/billing#credit-packs$`))
    await page.unroute('**/api/ai/chat')
  } finally {
    await removeModel(model.modelId)
  }
})

test('stop button calls the stop endpoint with the streaming message id', async ({ page }) => {
  test.setTimeout(150_000)
  await register(page, `chat-stop-${randomUUID()}@example.com`)
  const slug = slugOf(page)
  const model = await seedChatModel(slug)
  const messageIds = [newId(), newId(), newId()]
  try {
    // 模拟一条不会自行结束的流：发出 start 与第一段文本后保持打开，直到请求被中止；
    // 第三条只发 start（模拟上游首个输出前），此时 useChat 仍为 submitted
    await page.addInitScript(
      ({ messageIds }) => {
        const original = window.fetch
        let calls = 0
        window.fetch = (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (!url.endsWith('/api/ai/chat')) return original(input, init)
          const encoder = new TextEncoder()
          const send = (chunk: object) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)
          const body = JSON.parse(String(init?.body)) as { conversationId: string }
          const call = calls++
          const messageId = messageIds[call % messageIds.length]
          const stream = new ReadableStream({
            start(controller) {
              const metadata = { conversationId: body.conversationId, messageId }
              controller.enqueue(send({ type: 'start', messageId, messageMetadata: metadata }))
              if (call < 2) {
                controller.enqueue(send({ type: 'start-step' }))
                controller.enqueue(send({ type: 'text-start', id: 't1' }))
                controller.enqueue(send({ type: 'text-delta', id: 't1', delta: 'Partial answer' }))
              }
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('Aborted', 'AbortError')),
              )
            },
          })
          return Promise.resolve(
            new Response(stream, {
              headers: {
                'content-type': 'text/event-stream',
                'x-vercel-ai-ui-message-stream': 'v1',
              },
            }),
          )
        }
      },
      { messageIds },
    )
    // 第一条回复停止成功；第二条在停止前已因出错结束，接口幂等返回 failed
    const stopRequests: { path: string; body: unknown }[] = []
    await page.route('**/api/ai/chat/*/stop', async (route) => {
      const request = route.request()
      stopRequests.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() })
      await route.fulfill({
        status: 200,
        json: { status: stopRequests.length === 2 ? 'failed' : 'aborted' },
      })
    })

    await newConversation(page, slug)
    await expect(async () => {
      await page.reload()
      const trigger = page.getByRole('combobox', { name: 'Model', exact: true })
      expect(await trigger.count()).toBe(1)
      await expect(async () => {
        if (!(await page.getByRole('listbox').isVisible())) await trigger.click({ timeout: 1_000 })
        await expect(page.getByRole('listbox')).toBeVisible({ timeout: 500 })
      }).toPass({ timeout: 10_000, intervals: [100, 250, 500] })
      expect(
        await page.locator(`[role="option"][data-value=${JSON.stringify(model.modelId)}]`).count(),
      ).toBe(1)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('listbox')).toHaveCount(0)
      await chooseOption(trigger, { value: model.modelId })
    }).toPass({ timeout: 90_000, intervals: [2_000, 5_000] })
    await page.getByLabel('Message', { exact: true }).fill('Write a long story')
    await page.getByRole('button', { name: 'Send' }).click()
    const replies = page.getByRole('list', { name: 'Messages' }).getByRole('listitem', {
      name: 'Assistant',
    })
    await expect(replies.first()).toContainText('Partial answer')

    await page.getByRole('button', { name: 'Stop' }).click()
    await expect
      .poll(() => stopRequests)
      .toEqual([{ path: `/api/ai/chat/${messageIds[0]}/stop`, body: { slug } }])
    await expect(replies.first()).toContainText('Stopped')
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)

    await page.getByLabel('Message', { exact: true }).fill('Try again')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(replies.nth(1)).toContainText('Partial answer')
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect(replies.nth(1)).toContainText('This reply failed.')
    expect(stopRequests[1]).toEqual({ path: `/api/ai/chat/${messageIds[1]}/stop`, body: { slug } })
    await expect(replies.nth(1)).not.toContainText('Stopped')

    // 首个输出前停止也必须通知服务端，不能只中断本地读取
    await page.getByLabel('Message', { exact: true }).fill('Stop before output')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(replies).toHaveCount(3)
    await page.getByRole('button', { name: 'Stop' }).click()
    await expect.poll(() => stopRequests).toHaveLength(3)
    expect(stopRequests[2]).toEqual({ path: `/api/ai/chat/${messageIds[2]}/stop`, body: { slug } })
    await expect(replies.nth(2)).toContainText('Stopped')
  } finally {
    await removeModel(model.modelId)
  }
})

test('result page “Ask AI” opens a temporary-context chat with the recomputed result', async ({
  page,
}) => {
  test.setTimeout(180_000)
  const email = `chat-context-${randomUUID()}@example.com`
  await register(page, email)
  const slug = slugOf(page)
  const model = await seedChatModel(slug)
  const visited: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visited.push(frame.url())
  })
  try {
    // 等模型出现在空间中（KV 缓存 60 秒），之后以未登录访客身份从结果页进入
    await newConversation(page, slug)
    await page.context().clearCookies()
    // Life Path 计算器在 /life-path-number（separate-landing-homepage D1），首页是落地页
    await page.goto('/life-path-number')
    await fillDate(page, 'Date of birth', '1987-11-29')
    await page.getByRole('button', { name: 'Calculate' }).first().click()
    await expect(page.locator('#life-path-result')).toContainText('11')
    await page.getByTestId('ask-ai-button').click()

    // 未登录：登录后回到结果页并自动继续，进入模板临时上下文页（地址只带签名令牌）
    await expect(page).toHaveURL(/\/login\?redirect=%2Flife-path-number%3Funlock%3D/)
    const form = page.getByRole('form', { name: 'Sign in with password' })
    await form.getByLabel('Email', { exact: true }).fill(email)
    await form.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await form.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/app/${slug}/chat/context\\?token=`), {
      timeout: 30_000,
    })
    const contextUrl = page.url()
    expect(visited.some((url) => url.includes('/chat?context='))).toBe(false)
    expect(contextUrl).not.toMatch(/1987|11-29/)
    // 标题区显示「类型 · 关键结论」（取代旧摘要卡）
    await expect(
      page.getByRole('heading', { name: /^Your full numerology reading · 11/ }),
    ).toBeVisible()

    // 模板临时页不自动建对话：点击开场问题后才建对话并发送
    const bodies: { conversationId?: string }[] = []
    const messageId = newId()
    await page.route('**/api/ai/chat', async (route) => {
      const body = route.request().postDataJSON() as { conversationId?: string }
      bodies.push(body)
      await route.fulfill({
        status: 200,
        headers: { ...STREAM_HEADERS, 'x-conversation-id': body.conversationId ?? '' },
        body: uiStream(body.conversationId ?? '', messageId, [
          'Life Path 11 ',
          'invites intuition.',
        ]),
      })
    })
    // 点击可能早于水合：重试直到发出第一条消息
    const opening = page.getByRole('button', {
      name: 'How does my Life Path number shape the way I make decisions?',
    })
    await expect(async () => {
      if (bodies.length === 0 && (await opening.count()) > 0) await opening.click()
      expect(bodies.length).toBeGreaterThan(0)
    }).toPass({ timeout: 30_000, intervals: [1_000, 2_000] })
    const messages = page.getByRole('list', { name: 'Messages' })
    await expect(messages.getByRole('listitem', { name: 'Assistant' })).toHaveText(
      /Life Path 11 invites intuition\./,
    )
    const conversationId = bodies[0]?.conversationId ?? ''
    expect(conversationId).toMatch(new RegExp(`^${UUID}$`))
    const sql = fixtureDb()
    try {
      const [conversation] = await sql<{ subject_type: string }[]>`
        select subject_type from ai_conversation where id = ${conversationId}`
      expect(conversation?.subject_type).toBe('chart-result')
      const rows = await sql<{ role: string; parts: { type: string; text?: string }[] }[]>`
        select role, parts from ai_message where conversation_id = ${conversationId} and role = 'system'`
      expect(rows[0]?.parts[0]?.text).toMatch(
        /^\[context type=chart-result version=chart-result-v1\]/,
      )
      expect(rows[0]?.parts[0]?.text).toContain('"lifePath":{"value":11')
    } finally {
      await sql.end()
    }

    // 对话列表显示「结果」来源标签
    await page.goto(`/app/${slug}/chat`)
    const list = page.getByRole('region', { name: 'Conversations', exact: true })
    await expect(list.getByText('Result', { exact: true })).toBeVisible()

    // 篡改的令牌显示无效
    const tampered = new URL(contextUrl)
    const token = tampered.searchParams.get('token') ?? ''
    tampered.searchParams.set(
      'token',
      `${token.slice(0, 10)}${token[10] === 'A' ? 'B' : 'A'}${token.slice(11)}`,
    )
    await page.goto(tampered.pathname + tampered.search)
    await expect(page.getByRole('alert')).toContainText('invalid or belongs to another account')

    // 他人使用同一入口地址同样无效，不建对话
    await page.context().clearCookies()
    await register(page, `chat-context-other-${randomUUID()}@example.com`)
    const otherSlug = slugOf(page)
    const other = await seedChatModel(otherSlug)
    try {
      await newConversation(page, otherSlug)
      await page.goto(`/app/${otherSlug}/chat/context${new URL(contextUrl).search}`)
      await expect(page.getByRole('alert')).toContainText('invalid or belongs to another account')
    } finally {
      await removeModel(other.modelId)
    }
  } finally {
    await removeModel(model.modelId)
  }
})

// 按钮文字不换行：手机宽度下结果页「问 AI」按钮一行放得下（西语原文案曾折成两行）。
// 按钮最小高度 44px，单行时高度就是 44px，折行会更高。
test('result page “Ask AI” button fits on one line at phone width', async ({ page }) => {
  test.setTimeout(180_000)
  await register(page, `chat-button-${randomUUID()}@example.com`)
  const slug = slugOf(page)
  const model = await seedChatModel(slug)
  try {
    // 等模型出现在空间中（KV 缓存 60 秒），之后以未登录访客身份看结果页
    await newConversation(page, slug)
    await page.context().clearCookies()
    await page.setViewportSize({ width: 360, height: 740 })
    for (const { path, date, calculate } of [
      { path: '/life-path-number', date: 'Date of birth', calculate: 'Calculate' },
      { path: '/es/numero-de-vida', date: 'Fecha de nacimiento', calculate: 'Calcular' },
    ]) {
      await page.goto(path)
      await fillDate(page, date, '1987-11-29')
      await page.getByRole('button', { name: calculate, exact: true }).first().click()
      const button = page.getByTestId('ask-ai-button')
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      expect(box?.height, `${path}「${await button.textContent()}」折行了`).toBeLessThanOrEqual(44)
    }
  } finally {
    await removeModel(model.modelId)
  }
})
