import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createDb, plan, planPrice } from '@xuanxue/db'
import { databaseName } from '@xuanxue/db/test-database'
import { readLocalEnv } from '@xuanxue/db/worktree-env'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, expect, it } from 'vitest'
import { seedCatalog } from './catalog.ts'

// 正式价格同步脚本的真实入口（移植模板 #635）：演练会逐行打印目录套餐下每条 Stripe 价格的 provider_price_id。
// 这是脚本里原样打印外部数据的输出路径——误把连接串填进价格编号时，它会经这里到达控制台，
// 只有入口安装的输出遮挡能挡住。用大写协议名和 1 个字符的虚构口令，守住大小写与短口令两种写法。
const url = readLocalEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE')
if (!url) throw new Error('CLI redaction test requires the isolated worktree database URL')
const name = databaseName(url)
if (!/^xuanxue_wt_[a-z0-9_]+$/.test(name) && !(process.env.CI && name === 'xuanxue_ci'))
  throw new Error('CLI redaction test requires an isolated xuanxue_wt_* database')
const db = createDb({ connectionString: url })
afterAll(() => db.$client.end())

const SCRIPT = fileURLToPath(new URL('../scripts/sync-stripe-live.ts', import.meta.url))
const FAKE_HOST = 'secret-db.internal.example'
const PROBES = [
  { mapping: `POSTGRES://leak:x@${FAKE_HOST}:5432/prod`, amount: 101 },
  { mapping: `PostgreSQL://leak:Fict1onalPass@${FAKE_HOST}/prod`, amount: 102 },
]

it('演练打印库里误填成连接串的价格编号：标准输出与错误输出都不含口令和主机', async () => {
  // 演练只列目录套餐下的价格：探针挂在目录积分包上，金额不在目录内（标为目录外、不计入新增）
  await seedCatalog(db)
  const [pack] = await db.select().from(plan).where(eq(plan.key, 'reading_single'))
  if (!pack) throw new Error('Missing seeded reading_single plan')
  const probeIds: string[] = []
  try {
    for (const probe of PROBES) {
      const [row] = await db
        .insert(planPrice)
        .values({
          planId: pack.id,
          provider: 'stripe',
          providerPriceId: probe.mapping,
          interval: null,
          amount: probe.amount,
          currency: 'USD',
          active: false,
        })
        .returning({ id: planPrice.id })
      if (row) probeIds.push(row.id)
    }
    const result = spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT], {
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: url,
        BILLING_SYNC_DATABASE_CONFIRM: name,
      },
      encoding: 'utf8',
      timeout: 60_000,
    })
    const out = `${result.stdout}\n${result.stderr}`
    expect(result.status, out.slice(0, 2000)).toBe(0)
    // 两条探针行确实经真实入口打印到了标准输出
    expect(result.stdout).toContain('reading_single USD 101 [REDACTED]')
    expect(result.stdout).toContain('reading_single USD 102 [REDACTED]')
    for (const leaked of [FAKE_HOST, 'leak:', ':x@', 'Fict1onalPass'])
      expect(out).not.toContain(leaked)
  } finally {
    if (probeIds.length)
      await db
        .delete(planPrice)
        .where(and(eq(planPrice.planId, pack.id), inArray(planPrice.id, probeIds)))
  }
}, 90_000)
