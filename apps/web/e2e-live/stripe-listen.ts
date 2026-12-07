import { type ChildProcess, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { STRIPE_WEBHOOK_EVENTS } from '@xuanxue/billing/stripe-webhook-events'
import { loadEnv } from 'vite'
import { listenApiVersion, listenVersionProblem, readyLineReader } from './webhook-version.ts'

// 启动 `stripe listen` 把测试模式回调转发到本地 web，等待 Ready 后再开始测试；结束时只停止自己启动的进程。
// 需要已登录的 Stripe CLI（stripe login），或提供同一测试账号的 STRIPE_API_KEY；且根目录 .env.local 的 STRIPE_WEBHOOK_SECRET 与
// `stripe listen --print-secret` 一致（本地回调用该 secret 验签）。
// 与网站处理的事件、正式端点核对共用一份清单（packages/billing/src/stripe/webhook-events.ts）

export default async function globalSetup() {
  const env = loadEnv('worktree', fileURLToPath(new URL('../../../', import.meta.url)), '')
  const port = Number(env.WEB_PORT ?? 3000)
  const child: ChildProcess = spawn(
    'stripe',
    [
      'listen',
      // 账号默认 API 版本（2026-08-26.dahlia）与代码锁定的 2026-09-30.endive 不同，默认格式的事件会被拒收；
      // --latest 取 Stripe 端当前最新版本（https://docs.stripe.com/cli/listen），不能指定版本。曾是 2026-09-30.endive；
      // 2026-12-07 实测（CLI 1.53.1）已是 2026-11-18.endive，本地回调会被拒收：就绪时核对版本，不一致就停下并改走预发路径
      // （stripe-staging-endpoint.ts 核对预发测试端点的版本），见 docs/runbooks/p2-payment-integration.md「Stripe 首付自动化用例」。
      '--latest',
      '--events',
      STRIPE_WEBHOOK_EVENTS.join(','),
      '--forward-to',
      `http://localhost:${port}/api/billing/webhooks/stripe`,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      // 未 stripe login 时以应用同一测试账号的密钥监听（经环境变量传入，不出现在进程参数中）
      env: {
        ...process.env,
        ...(!process.env.STRIPE_API_KEY && process.env.STRIPE_SECRET_KEY
          ? { STRIPE_API_KEY: process.env.STRIPE_SECRET_KEY }
          : {}),
      },
    },
  )
  // 失败或超时时只停止本函数启动的这个进程（按 PID），不按名称结束其他 stripe 进程
  const stop = () => {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null)
      process.kill(child.pid, 'SIGTERM')
  }
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(
        () => finish(new Error('stripe listen did not become ready')),
        60_000,
      )
      // 标准输出与错误输出各自按完整行读（输出可能分块到达）；就绪行写明转发通知用的 API 版本：
      // 与锁定版本不同时本地回调全部被拒，停下并指向预发路径。就绪行里有签名密钥，不打印
      const watch = (stream: NodeJS.ReadableStream | null) => {
        const read = readyLineReader()
        stream?.on('data', (chunk: Buffer) => {
          const line = read(chunk.toString())
          if (line === null) return
          const problem = listenVersionProblem(listenApiVersion(line))
          finish(problem ? new Error(problem) : undefined)
        })
      }
      watch(child.stdout)
      watch(child.stderr)
      child.once('exit', (code) => finish(new Error(`stripe listen exited with ${code}`)))
      child.once('error', () => finish(new Error('stripe listen could not start')))
    })
  } catch (error) {
    stop()
    throw error
  }
  return stop
}
