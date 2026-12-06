import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createDb, plan, planPrice } from '@xuanxue/db'
import { databaseName, isIsolatedDatabaseName } from '@xuanxue/db/test-database'
import { readLocalEnv } from '@xuanxue/db/worktree-env'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, expect, it } from 'vitest'
import { seedCatalog } from './catalog.ts'

// 正式价格同步脚本的真实入口（移植模板 #635，第 1 轮审查补单引号样本）：
// - 演练逐行打印目录套餐下每条 Stripe 价格的 provider_price_id：误填成连接串时只打印占位（printableMapping）；
// - 模型授权诊断原样打印免费档的模型名：误填成连接串时只有入口安装的输出遮挡能挡住。
// 样本含大写协议名、1 个字符口令和口令里的单引号。
const url = readLocalEnv('CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE')
if (!url) throw new Error('CLI redaction test requires the isolated worktree database URL')
const name = databaseName(url)
// 隔离库判定与配置层一致（packages/db/test-database.ts）
if (!isIsolatedDatabaseName(name))
  throw new Error('CLI redaction test requires an isolated test database')
const db = createDb({ connectionString: url })
afterAll(() => db.$client.end())

const SCRIPT = fileURLToPath(new URL('../scripts/sync-stripe-live.ts', import.meta.url))
const FAKE_HOST = 'secret-db.internal.example'
const PROBES = [
  { mapping: `POSTGRES://leak:x@${FAKE_HOST}:5432/prod`, amount: 101 },
  { mapping: `PostgreSQL://leak:Fict1onalPass@${FAKE_HOST}/prod`, amount: 102 },
  { mapping: `postgres://leak:ab'Quot3dPass@${FAKE_HOST}:5432/prod`, amount: 103 },
]
// 模型名探针：只能靠输出遮挡挡住
const MODEL_PROBE = `postgres://leak:cd'Mod3lPass@${FAKE_HOST}/prod`

it('演练打印库里误填成连接串的价格编号：标准输出与错误输出都不含口令和主机', async () => {
  // 演练只列目录套餐下的价格：探针挂在目录积分包上，金额不在目录内（标为目录外、不计入新增）
  await seedCatalog(db)
  const [pack] = await db.select().from(plan).where(eq(plan.key, 'reading_single'))
  if (!pack) throw new Error('Missing seeded reading_single plan')
  const [free] = await db.select().from(plan).where(eq(plan.key, 'free'))
  if (!free) throw new Error('Missing seeded free plan')
  const probeIds: string[] = []
  try {
    await db
      .update(plan)
      .set({ features: { ...free.features, models: [...free.features.models, MODEL_PROBE] } })
      .where(eq(plan.id, free.id))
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
    // 探针行确实经真实入口打印到了标准输出，编号只打印占位
    for (const probe of PROBES)
      expect(result.stdout).toContain(`reading_single USD ${probe.amount} (unrecognized id)`)
    // 模型名探针经诊断行打印，已被遮挡
    expect(result.stdout).toMatch(/MISSING free models: .*\[REDACTED\]/)
    for (const leaked of [FAKE_HOST, 'leak:', ':x@', 'Fict1onalPass', 'Quot3dPass', 'Mod3lPass'])
      expect(out).not.toContain(leaked)
  } finally {
    await db.update(plan).set({ features: free.features }).where(eq(plan.id, free.id))
    if (probeIds.length)
      await db
        .delete(planPrice)
        .where(and(eq(planPrice.planId, pack.id), inArray(planPrice.id, probeIds)))
  }
}, 90_000)
