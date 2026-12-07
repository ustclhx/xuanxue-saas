#!/usr/bin/env -S node --experimental-strip-types
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TemplateConfig } from '@xuanxue/config'
import { createDb } from '@xuanxue/db'
import { readLocalEnv } from '@xuanxue/db/worktree-env'
import { isMain } from '../../../scripts/lib/is-main.mjs'
import templateConfig from '../../../template.config.ts'
import { syncCatalog } from '../src/catalog.ts'
import { createPayPalProvider } from '../src/paypal/index.ts'
import { createStripeProvider } from '../src/stripe/adapter.ts'
import { failureLines, LiveSyncError, loadOptionalEnvFile } from './sync-failure.ts'

// 此 CLI 只允许测试同步，关闭的 provider 不读取凭据、不构建实例。
export function createSyncProviders(
  readEnv: (name: string) => string | undefined = readLocalEnv,
  billing: Pick<
    TemplateConfig['billing'],
    'enabled' | 'providers' | 'statementSuffix'
  > = templateConfig.billing,
) {
  if (readEnv('BILLING_SYNC_MODE') !== 'test')
    throw new LiveSyncError('BILLING_SYNC_MODE=test is required; live/production sync is forbidden')
  return (billing.enabled ? billing.providers : []).map((provider) => {
    if (provider === 'stripe') {
      const secretKey = readEnv('STRIPE_SECRET_KEY')
      if (!secretKey?.startsWith('sk_test_'))
        throw new LiveSyncError('Explicit Stripe test credentials are required')
      // 卡账单站名后缀取根配置：之后新建的订阅商品带「账户缩短前缀 后缀」描述（已有商品不改）
      return createStripeProvider({
        secretKey,
        webhookSecret: '',
        statementSuffix: billing.statementSuffix,
      })
    }
    const clientId = readEnv('PAYPAL_CLIENT_ID')
    const clientSecret = readEnv('PAYPAL_CLIENT_SECRET')
    if (!clientId || !clientSecret)
      throw new LiveSyncError('Explicit PayPal sandbox credentials are required')
    const tokens = new Map<string, { value: string; expiresAt: number }>()
    return createPayPalProvider({
      environment: 'sandbox',
      clientId,
      clientSecret,
      fetch,
      cache: {
        async get(key) {
          const token = tokens.get(key)
          return token && token.expiresAt > Date.now() ? token.value : null
        },
        async put(key, value, options) {
          tokens.set(key, { value, expiresAt: Date.now() + options.expirationTtl * 1000 })
        },
      },
    })
  })
}

async function sync(readEnv: (name: string) => string | undefined) {
  const providers = createSyncProviders(readEnv)
  const url = readEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE')
  if (!url) throw new LiveSyncError('Missing local billing database URL')
  const db = createDb({ connectionString: url })
  try {
    console.log(
      `Synced ${await syncCatalog(db, providers)} template example price mappings in test/sandbox mode.`,
    )
  } finally {
    await db.$client.end()
  }
}

/** 本地配置目录：显式给出时用它（必须是绝对路径），否则为仓库根 */
export function configRoot(explicit: string | undefined): string {
  if (explicit) {
    if (!isAbsolute(explicit))
      throw new LiveSyncError('BILLING_SYNC_ENV_ROOT must be an absolute path')
    return explicit
  }
  return fileURLToPath(new URL('../../../', import.meta.url))
}

if (isMain(import.meta.url)) {
  // 同一个安全出口：不打印原始异常和 cause（连接串、口令、支付平台的说明文字）
  try {
    // 本地配置（.env.local、.env.worktree）所在目录：默认仓库根；BILLING_SYNC_ENV_ROOT 只供命令入口用例指向临时目录，
    // 让用例不读工作区真实配置
    const root = configRoot(process.env.BILLING_SYNC_ENV_ROOT)
    // .env.local 在脚本里读（不用 node --env-file-if-exists）：文件是目录或读不了时也走这个安全出口
    loadOptionalEnvFile(join(root, '.env.local'))
    await sync((name) => readLocalEnv(name, process.env, root))
  } catch (error) {
    for (const line of failureLines(error, 'Billing sync failed')) console.error(line)
    process.exitCode = 1
  }
}
