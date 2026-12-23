import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'

const mocks = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('@tanstack/react-start/server', () => ({
  createStartHandler: () => mocks.start,
  defaultStreamHandler: vi.fn(),
}))
vi.mock('@xuanxue/platform/cloudflare', () => {
  const stub = () => ({})
  return {
    createCloudflareRequestMetadata: () => ({ requestId: 'test-request' }),
    createCloudflareBackgroundTasks: stub,
    createCloudflareDatabase: stub,
    createCloudflareKv: stub,
    createCloudflareQueue: stub,
    createCloudflareRateLimiter: stub,
  }
})
vi.mock('@xuanxue/storage/cloudflare', () => ({ createCloudflareStorage: () => ({}) }))
vi.mock('./env.ts', () => ({
  checkEnv: () => undefined,
  pluginBindingStatus: () => ({}),
  shareRendererBinding: () => undefined,
  webEnvSchema: z.object({}),
}))
vi.mock('./sentry.ts', () => ({
  instrumentWeb: (handler: unknown) => handler,
  captureServerError: vi.fn(),
  sentryEnabled: () => false,
}))
vi.mock('../project-gate.ts', () => ({ staticFirst: true, gateProjectRequest: () => undefined }))
vi.mock('../../features/admin/gate.ts', () => ({ gateAdminRequest: (request: Request) => request }))
vi.mock('../../features/i18n/request.server.ts', () => ({
  localizeRequest: (_request: unknown, _runtime: unknown, next: () => unknown) => next(),
}))

import cloudflare from '../../server.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const env = {
  APP_URL: 'https://arcanumber.com',
  BETTER_AUTH_SECRET: 'test-only-'.repeat(4),
  GOOGLE_CLIENT_ID: 'test',
  GOOGLE_CLIENT_SECRET: 'test',
  TURNSTILE_SECRET_KEY: 'test',
} as unknown as Cloudflare.Env

it.each([
  ['/s/numerology/SECRET', '/s/:token'],
  ['/share-card/numerology/SECRET.png', '/share-card/:token'],
  ['/api/files/shared/SECRET', '/api/files/shared/:token'],
  ['/api/auth/reset-password/SECRET', '/api/auth/reset-password/:token'],
  ['/api/health', '/api/health'],
  ['/pricing', '/pricing'],
])('请求日志不含路径里的令牌，普通路径原样：%s', async (path, logged) => {
  vi.stubGlobal('__APP_VERSION__', 'test')
  const lines: string[] = []
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation((line) => void lines.push(String(line)))
  const request = () =>
    cloudflare.fetch(
      new Request(`https://arcanumber.com${path}?token=SECRET`) as Parameters<
        typeof cloudflare.fetch
      >[0],
      env,
      { waitUntil: () => {} } as unknown as ExecutionContext,
    )
  mocks.start.mockResolvedValueOnce(new Response('ok'))
  expect((await request()).status).toBe(200)
  // 处理抛错时的那条日志同样遮掉
  mocks.start.mockRejectedValueOnce(new Error('failed'))
  expect((await request()).status).toBe(500)
  const paths = lines
    .filter((line) => line.includes('"http.request"'))
    .map((line) => JSON.parse(line).path)
  expect(paths).toEqual([logged, logged])
  expect(lines.join('\n')).not.toContain('SECRET')
})
