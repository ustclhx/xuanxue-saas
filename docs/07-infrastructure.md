# 07 · 基础设施、环境与部署

## 0. 部署准备

新站在准备任何新环境之前，先按[新站上线卡点](runbooks/launch-gate.md)完成本地 Demo 验收；该清单同时是上线前的核对表。

Cloudflare 项目创建自身的 Postgres、Hyperdrive、KV、Queues、R2 与域名资源；自托管项目从同 SHA 镜像与 release bundle 初始化空白主机。开发使用隔离本地数据库，上线前完成权限、备份恢复、健康与支付配置验收，资源和凭据以本项目 `PROJECT_SETUP.md` 为准。

| 阶段 | 时间 | 数据库 | 连接方式 | Worker 部署 | 域名 | 备份 |
|---|---|---|---|---|---|---|
| **阶段一：开发与云端 staging 测试** | 从 Phase 0 到完成最小原型 | 本地开发：Docker PG（`infra/local`）；线上 staging：Neon `xuanxue_staging` | 本地开发直连；staging：Hyperdrive → Neon 非 pooled TLS 直连（§2） | staging 部署到 `*.workers.dev` | 不需要 | 不做 |
| **阶段二：生产上线**（派生项目参考） | 完成最小原型之后 | production：Neon Launch 的独立项目；staging 为同组织另一项目（2026-10-15 随组织升级为 Launch 计费） | Hyperdrive → Neon 非 pooled TLS 直连（与 staging 相同） | staging / production，绑定自定义域名 | 需要（可先用已有 Zone 的子域名） | 必须：Neon PITR + 独立逻辑备份与恢复演练 |

**2026-10-15 用户决定**：Cloudflare 形态的生产数据库使用 Neon 付费档，不自建 PG，不建设 Tunnel / Workers VPC，计划与任务见 `docs/08-roadmap.md`「Cloudflare 生产上线」。§1 的自建 PG、§2 的 Workers VPC / Access 方案保留为历史与后路，不再是阶段二默认。

**最小原型**指 Phase 0–3 完成：可以注册登录、开通套餐或购买积分、进行一次计费正确的 AI 对话（见 `docs/08-roadmap.md`）。

**当前状态（2026-10-19）**：本项目只使用 Cloudflare Workers 部署。模板演示期的生产与测试实例已全部拆除，原资源 ID 已失效；本项目上线须创建自身的 Neon 项目、Cloudflare 资源和凭据。配置、workflow 与 runbook 保留供上线使用，staging 由 main 自动发布。生产 live 支付与收款主体在本项目上线清单中验收，方法见 `docs/05-billing.md` §8、本文件 §8 与 production runbook。开放注册前恢复默认 Cron 并复核费用。

Phase 0 本机链路的历史实测条件与当前观察范围：

- 切换前 staging 访问旧数据库要求开发者本机与 `cloudflared` 在线；当前线上 Neon 链路已解除此依赖，旧 Tunnel / VPC 资源已删除。
- Phase 0 请求绕回本机，其延迟基线只验证原链路可用，不能代表 Neon 或生产环境。
- 本机 PG 不做备份；Neon staging 为可重建测试数据，24 小时观察显示 compute 常驻约 165 CU-hrs/月，超出 Free 100 CU-hrs；2026-10-10 曾决定测试阶段保持 Free，2026-10-15 已随组织升级为 Launch（见 runbook staging-neon §6 与 production-neon §4），staging 不替代生产备份方案。阶段一的旧 Hyperdrive、Tunnel 与 Workers VPC 资源已于 2026-10-10 删除。

### 部署资源自动解析（Cloudflare）

> 本项目 staging 与 production 的 KV、Hyperdrive 均已在 `wrangler.jsonc` 固定真实 ID，限流 `namespace_id` 沿用现有号段（不采用生成器号段）；解析步骤按下文「已固定优先」不调用资源 API。

KV、R2 桶与队列（含死信队列）不再手工创建和回填 ID，由 `pnpm deploy:resources` 在部署前按约定名称查找或创建，
写出已填好 ID 的部署配置 `apps/{web,jobs}/wrangler.deploy.json`（已 gitignore），已提交的 `wrangler.jsonc` 不被修改。
设计与取舍见 `openspec/changes/archive/2026-12-11-add-deploy-autoprovision/design.md`。

```sh
pnpm deploy:resources --env production            # 只读计划：列出每个绑定的期望名称、来源与 ID
pnpm deploy:resources --env production --apply --allow-production   # 维护者本地一次性补齐生产资源
pnpm deploy:resources --env production --verify   # 另行核对已固定 ID 在账号中存在
pnpm deploy:resources --env staging --apply       # 带预发的项目：创建缺失的 KV / R2 / 队列（staging 流水线即运行此命令）
```

- **已固定优先**：`wrangler.jsonc` 中写着真实 ID 的 KV / Hyperdrive 原样沿用，不查找也不创建；只有缺少 ID 或占位格式（24 个 0 加 8 位十六进制）才解析。
  目标环境的 KV 与 Hyperdrive 全部已固定时，R2 与队列按配置名称沿用，整次解析不调用 API，已有项目不需要给令牌加权限。
  **不要删除已填写的 ID**：删除后会按约定名称新建空资源（新 KV 意味着全部会话失效）。
- **命名约定**：前缀与后缀从该环境 web Worker 名推出（`acme-web-production` → `acme-` 与 `-production`）。
  `CACHE` → `<前缀>cache<后缀>`，`HYPERDRIVE` / `HYPERDRIVE_CACHED` → `<前缀>hyperdrive<后缀>` / `<前缀>hyperdrive-cached<后缀>`，
  插件新增的 KV → `<前缀><绑定名小写，_ 换成 -><后缀>`；R2 与队列用配置里的 `bucket_name` / `queue`。web 与 jobs 的同名绑定解析为同一个资源。
  改 Worker 名或前缀会改变约定名称；同一账号中两个项目不要用相同前缀，按名称找到的资源无法自动判定归属。
- **运行模式与退出码**：默认只读；`--apply` 按 KV → R2 → 死信队列 → 队列的顺序创建，每建一项重新查询确认，失败即停，重跑沿用已建资源。
  production 不加 `--allow-production` 时只查找不创建。每次运行先删除上次的部署配置；退出码 0 已写出部署配置，1 解析失败或仍有缺项，2 参数错误。
  同名资源多于一个、令牌缺权限时失败并指出缺少的权限，不跳过绑定。
- **不能自动创建的资源**：
  - Hyperdrive 需要数据库连接串，默认只按名称查找，缺失即失败。做法二选一：按 [production runbook §3a](./runbooks/production-neon.md#3a-hyperdrive)（带预发的项目 staging 按预发数据库手册 §3）
    在控制台创建（一个关闭缓存，一个开启缓存 `max_age=60`）并填回 ID；或仅在本地运行
    `HYPERDRIVE_APP_URL=… pnpm deploy:resources --env <env> --apply --create-hyperdrive`（连接串只从进程环境读取，不进参数与输出，CI 不启用）。
  - 限流 `namespace_id` 由项目分配：Cloudflare 没有列出或创建它的接口，账号内同一 ID 共享计数（[Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)，2026-11-25 核对）。命令只检查项目内互不相同。
  - `R2_ACCOUNT_ID` / `AI_GATEWAY_ACCOUNT_ID` 为空时用 `CLOUDFLARE_ACCOUNT_ID` 补齐；`AI_GATEWAY_ID`、`TURNSTILE_SITE_KEY`、`routes`、`APP_URL` 仍由项目填写，plan 中列为缺项。
- **API 令牌权限**（按 GitHub environment 拆分，使用者 2026-11-25 确认）。命令只读取 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，`wrangler login` 的登录态不能代替；
  缺凭据时 plan 会列出所需权限。权限名在各 API 页面的 Token permissions 核对（2026-11-25）：
  [KV list](https://developers.cloudflare.com/api/resources/kv/subresources/namespaces/methods/list/) /
  [create](https://developers.cloudflare.com/api/resources/kv/subresources/namespaces/methods/create/)、
  [R2 list](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/methods/list/) /
  [create](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/methods/create/)、
  [Queues list](https://developers.cloudflare.com/api/resources/queues/methods/list/) /
  [create](https://developers.cloudflare.com/api/resources/queues/methods/create/)、
  [Hyperdrive list](https://developers.cloudflare.com/api/resources/hyperdrive/subresources/configs/methods/list/) /
  [create](https://developers.cloudflare.com/api/resources/hyperdrive/subresources/configs/methods/create/)。

  | 令牌 | 在部署权限之外增加 | 说明 |
  | --- | --- | --- |
  | GitHub `staging` environment（带预发的项目） | Workers KV Storage Write、Workers R2 Storage Write、Queues Write，以及 Hyperdrive Read（查找需要对应的 Read） | 流水线 `--apply` 创建缺失资源 |
  | GitHub `production` environment | Workers KV Storage Read、Workers R2 Storage Read、Queues Read、Hyperdrive Read | 只查找；缺资源即失败 |
  | 维护者本地令牌 | 按需加 Write 与 Hyperdrive Write | `--allow-production`、`--create-hyperdrive` 只在本地运行 |

  所有资源都已固定 ID 的环境不调用这些 API，无需新增权限。
  例外是发版文件桶：两个环境的部署都要往 `RELEASE_ASSETS` 写文件（§6），production 的 R2 权限也要是 Workers R2 Storage Write
  （[权限说明](https://developers.cloudflare.com/r2/api/tokens/#permission-groups)，2026-12-24 核对）。
- **流水线接入**（§5）：production 在构建前只做 plan，带预发的项目 staging 在迁移前运行 `--apply`；jobs 构建与部署加 `--config wrangler.deploy.json`，
  web 构建设 `WRANGLER_DEPLOY_CONFIG=wrangler.deploy.json`（`vite.config.ts` 把它作为 Cloudflare 插件的 `configPath`，仍需 `CLOUDFLARE_ENV` 选择环境）。
  部署命令加 `--no-x-provision` 关闭 Wrangler 自身的自动创建（wrangler 4.146.0 实测，见 design 决策 1），并以 `--message <完整 SHA>` 在控制台的部署记录中标出提交。
- **Workers Builds 不是支持的部署入口**：它的默认部署命令直接读取已提交配置，占位 ID 会部署失败；Builds 用环境变量覆盖 Worker 名；构建变量在运行时不可见；
  Wrangler 自动创建的资源 ID 不会写回配置（[Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)、
  [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)，2026-11-25 核对）。迁移、Sentry 与版本门也只在 GitHub Actions 中执行。
- **回滚**：在部署工作流中删除解析步骤、`--config wrangler.deploy.json`、`WRANGLER_DEPLOY_CONFIG` 与 `--no-x-provision`，即回到直接读 `wrangler.jsonc`。
  已固定 ID 的项目不受影响；依赖自动解析的项目先把 plan 末尾打印的 ID 清单填回 `wrangler.jsonc`。已创建的资源不删除，命令也没有删除功能。

### 首次部署后的增长接入

新站上线前的完整卡点见[新站上线卡点](runbooks/launch-gate.md)。

新站按 `create-project` → `deploy:resources`（Cloudflare）→ 首次部署 → `growth:provision` 的顺序接入。自托管项目完成自身的首次部署后也可运行增长命令。

| | `deploy:resources` | `growth:provision` |
|---|---|---|
| 时机 | 构建前解析部署绑定 | 首次部署后使用已迁移的数据库、可访问的站点地图与 MCP 端点 |
| 运行地点与凭据 | GitHub Actions 使用部署令牌，production 流水线只读 | 维护者在本机通过钥匙串提供数据库直连、Google、Bing、pvuv 和 Cloudflare DNS 凭据，通过本机 SSH 访问 Plausible |
| 失败影响 | 阻断部署 | 影响增长数据接入或收录，发布照常运行 |

上线后先运行 `pnpm growth:provision` 核对计划，再加 `--apply`。 [增长数据源接入手册](runbooks/growth-provision.md)

## 1. 自建 Postgres（后路，未采用）

2026-10-15 起生产使用 Neon 付费档（§0），仓库不再提供 VPS 上的 PG / cloudflared / WAL-G Compose。若以后改为自建 PG，经 Cloudflare Tunnel 或 Workers VPC 暴露给 Hyperdrive（§2），沿用下表的数据库账号划分。

### 数据库账号
| 账号 | 权限 | 用途 |
|---|---|---|
| `app` | 业务表 DML | Hyperdrive 连接使用 |
| `migrator` | DDL | 仅 CI / 迁移使用 |
| `readonly` | SELECT | 数据分析、排查 |

只使用标准 PG 特性与常见扩展（`pgcrypto`、`pg_trgm`，可选 `pgvector`），更换为 Neon / Supabase / RDS 时只需修改 Hyperdrive 配置。

## 2. Hyperdrive 与数据库连接

### 阶段一线上 staging：Neon（main 自动发布已验收）

Neon 项目 `xuanxue-staging`（2026-10-15 前为 Free，现随组织为 Launch 计费，计算 0.25–2 CU），Postgres 17、`aws-us-west-2`，数据库 `xuanxue_staging`；Hyperdrive 使用 app 的非 pooled 直连与 `sslmode=require`。migrator 为数据库/public owner，仅用于迁移，readonly 用于排查。Console 创建角色默认加入 `neon_superuser`；受限角色通过 SQL 创建，再由默认 owner 授权，原 `02-db-grants.sql` 不变。2026-10-08 已验证三角色均无高权限 flags/该成员身份，app DDL 与审计 UPDATE、readonly DELETE 均被拒绝。

| 绑定 | 新资源 | ID | 状态 |
|---|---|---|---|
| `HYPERDRIVE` | `xuanxue-staging-neon` | `<resource-id>` | web/jobs staging 已部署使用，缓存关闭 |
| `HYPERDRIVE_CACHED` | `xuanxue-staging-neon-cached` | `<resource-id>` | web/jobs staging 已部署使用，缓存开启，创建参数 max_age 60 |

缓存 API 省略默认字段，官方默认 max_age 为 60 秒，详见 [操作记录](./runbooks/staging-neon.md#3-hyperdrive-与切换)。计费、会话及权限读写使用不缓存的 `HYPERDRIVE`。新关缓存 Hyperdrive 经 remote preview 的 Neon 锁探针七场景/49 断言已通过，证据见下文；§8 保留本机链路历史延迟，不能作为 Neon 业务 Worker 延迟基线。

### Workers VPC（切换前 staging 与阶段二自建 PG）

Hyperdrive 通过 Workers VPC 服务经 Tunnel 访问私有数据库，**不需要公网主机名、DNS 记录、Access 应用或 Service Token**。链路：Worker → Hyperdrive → Workers VPC 服务（TCP）→ Tunnel → `cloudflared` → Postgres。

步骤（在 `docs/runbooks/hyperdrive-tunnel.md` 中细化）：
1. 创建一个专用 Tunnel，在数据库所在机器上运行 `cloudflared`（阶段一为 `infra/local` 中的可选 `cloudflared` 服务）。
2. Postgres 必须启用 TLS（Workers VPC 的要求）；阶段一使用自签证书，VPC 服务设置为不校验证书。
3. `wrangler vpc service create <name> --type tcp --tcp-port 5432 --app-protocol postgresql --tunnel-id <tunnel-id> --hostname <cloudflared 可达的数据库主机名>`（或 `--ipv4`）；阶段一的自签证书加 `--cert-verification-mode disabled`。
4. 创建两个 Hyperdrive 配置，指向该 VPC 服务（`wrangler hyperdrive create <name> --service-id <id> --database ... --user app ...`）：
   - `app-db`：**关闭缓存**
   - `app-db-cached`：开启缓存（max_age 按需要，如 60s）
5. 在 `apps/web`、`apps/jobs` 的 wrangler 配置中绑定为 `HYPERDRIVE`、`HYPERDRIVE_CACHED`。

### 备选方式：公网主机名 + Access（阶段二可选）

为 PG 配置 TCP 类型的公共主机名（如 `pg.example.com`），为其创建 Access 应用与 Service Token，Hyperdrive 带 Access 的 client id / secret 连接。需要域名与 DNS 编辑权限；优点是 CI 可以经 `cloudflared access tcp` 直接连库执行迁移（见 §5）。

连接代码：

```ts
// packages/db/src/client.ts
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from './schema'

export function createDb(hd: Hyperdrive) {
  const sql = postgres(hd.connectionString, {
    max: 5,                // 单个 Worker 调用内的并发连接数
    fetch_types: false,    // 省掉一次类型查询往返
    prepare: true,
  })
  return drizzle(sql, { schema })
}
// 每个请求调用一次 createDb(env.HYPERDRIVE)，不要缓存到模块作用域
```

### 查询往返次数

- **Drizzle 查询一趟**：参数都是空值、字符串、数字、布尔或 bigint 时，语句和参数一起发出，第一次执行、事务内、重复执行都一样；`begin`、`commit` 各算一趟。Drizzle 的时间列和 JSON 列先转成文本，也在此列。直接在 `sql` 片段里放数组、日期对象或二进制时，仍先问数据库参数类型，跑两趟。
- **`$client` 模板**（具名语句）保持驱动原样：同一连接上第一次执行先问类型，跑两趟；之后复用，跑一趟。`sql.json()` 不论内容都先问类型。不带参数的查询本来就是一趟。
- **靠的是依赖补丁**，不是 `prepare: true`。postgres.js 3.4.9 自己会先问类型再执行；Drizzle 走 `sql.unsafe()`，驱动在那里把 `prepare` 固定为 `false`，所以原来每条都是两趟（[Cloudflare 的 postgres.js 说明](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-drivers-and-libraries/postgres-js/)，2026-12-25 核对）。补丁登记与去掉条件见 [依赖补丁](third-party.md#依赖补丁)，由 `packages/db/test/query-roundtrip.test.ts` 守着。
- **同时发出的查询**：带参数的查询拿到结果后，同一连接才发下一条，所以 `Promise.all` 会用上其余连接（最多 `max` 个）。等待期间数据库连接一直被占着（[Hyperdrive 排错](https://developers.cloudflare.com/hyperdrive/observability/troubleshooting/)，2026-12-25 核对），长事务也是。
- **参数类型要和列一致**：Drizzle 查询里，驱动不再按列类型转换字符串和数字。布尔列传布尔值；JSON 列用 Drizzle 的 `jsonb` 列或 `sql.json()`，直接写 SQL 时用 `${JSON.stringify(value)}::text::jsonb`，不要传裸数字。

## 3. 环境

| 环境 | Web | 数据库 | 支付 | 说明 |
|---|---|---|---|---|
| local | `wrangler dev` / `vite dev`（workerd） | 本地 Docker PG | Stripe test / PayPal sandbox | Hyperdrive 使用 `localConnectionString` 直连本地 PG；R2/KV/Queues 由 Miniflare 模拟 |
| preview（模板） | 每个 PR 一个 Worker 预览版本 | staging 库（**只读 schema**） | 测试模式 | 可选；PR 不得对 staging 库执行迁移，含 schema 变更的 PR 不部署预览（或改用本地验证） |
| staging（模板与保留预发的项目） | 阶段一：`*.workers.dev`；阶段二：`*.staging.<域名>` | 阶段一线上：Neon `xuanxue_staging`；阶段二：生产服务器上的独立 database 或独立实例 | 测试模式 | main 自动发布已验收；24 小时观察见 Neon runbook |
| production | 自定义域名（派生项目） | 生产库 | 正式 | 模板演示实例已于 2026-10-18 拆除；`env.production` 保留为参考 |

Wrangler 使用 `env.production`（带预发时另有 `env.staging`）区分绑定与变量。新生成的项目不带预发：上线前在本地演示里检查，首次正式发布在 `RELEASE_PHASE=testing` 下进行并按 [上线门禁](./runbooks/launch-gate.md) 的「正式环境首次上线核对」逐条核对。

### 本地多 Worker 联调（已实测，wrangler 4.146 / @cloudflare/vite-plugin 1.62）

采用**两个进程**：`apps/web` 跑 `vite dev`，`apps/jobs` 跑 `wrangler dev`（`apps/jobs/scripts/dev.mjs`，端口取自 `.env.worktree` 的 `JOBS_PORT` / `JOBS_INSPECTOR_PORT`，并带 `--test-scheduled`）。根目录 `pnpm dev`（`turbo run dev`）同时启动两者。两个进程经本机 dev registry 自动互连，无需额外配置：
- web 的 `AI_MEDIA_WORKFLOW`（`script_name: "jobs"`）能创建 jobs 中定义的 Workflow 实例并查询状态；
- web 的 `EMAIL_QUEUE` producer 投递的消息由 jobs 的消费者处理；
- 手动触发 Cron：`curl "http://localhost:$JOBS_PORT/__scheduled?cron=*/5+*+*+*+*"`。
- 调试路由（仅 `vite dev`，生产构建返回 404）：`POST /api/dev/workflow` 启动实例、`GET /api/dev/workflow?id=` 查询状态、`POST /api/dev/email` 投递一封验证邮件（jobs 默认以 log 通道处理，只打日志）。

备选：Vite 插件的 `auxiliaryWorkers: [{ configPath: '../jobs/wrangler.jsonc' }]` 在单进程内同时运行两个 Worker，Workflow、Queue、Cron（经 `/cdn-cgi/local/explorer/api/local/scheduled?worker=jobs`）同样可用；未采用的原因是 jobs 会改由 web 的 Vite 构建并出现在 web 的构建产物中，与 jobs 独立部署（`wrangler deploy`）的方式不一致。

数据库连接：postgres.js 3.4.9 在 workerd 中调用 `sql.end()` 会产生无法捕获的「Stream was cancelled」，连接失败时其 socket 内部 promise 也会出现未处理的 rejection（不影响查询本身的错误传递）。因此 Worker 中按请求 / 事件创建 `createDb()`、不显式关闭，连接随请求结束由 workerd 回收，Hyperdrive 在边缘维护连接池；测试中由 `onUnhandledError` 只忽略来自该 polyfill 的 rejection（`packages/db/test/postgres-socket-rejection.ts`）。

## 4. 环境变量与绑定清单

### Secrets（线上 Wrangler secrets；本地 app `.dev.vars`，支付入口 `.env.local`）

本地支付入口是根目录 `.env.example` / `.env.local`：提交的模板仅含键和占位符，本地文件放真值且已 gitignore。当前只加载 Stripe/PayPal 五项支付凭据、billing CLI 的 test 开关与可选数据库连接。

- Web / Jobs：通过 `pnpm dev` 或 app 的 `dev` 脚本启动时，把五项支付变量同步到该 app 的 `.dev.vars` 管理区块；进程环境优先，原有认证配置保留。直接调用 `wrangler dev` 会绕过此同步，应使用项目脚本。
- billing seed / sync：Node 内置 dotenv 入口读取根 `.env.local`，共用同样的支付变量名；显式进程环境优先，空数据库值回退到 `.env.worktree`。同步 staging 时须明确指定 staging app 连接并核对库名。
- 认证：仍按 `apps/web/.dev.vars.example` 配置 app `.dev.vars`，OAuth mock 与邮件 log 保持原配置。
- 文本 AI：默认 Provider 密钥存于 Cloudflare AI Gateway BYOK；本地手动把 `AI_GATEWAY_TOKEN` 写入 `apps/web/.dev.vars`，可选的 Provider 密钥也写入同一文件的支付管理区块之外。默认 dev 支付同步只管理五项支付变量，不会把根 `.env.local` 或 shell 中的 AI 密钥同步到 Worker；非敏感 `AI_GATEWAY_ACCOUNT_ID` / `AI_GATEWAY_ID` 配置在 web 的 Wrangler vars（本地使用顶层 `vars`，线上使用对应环境的 `vars`）。不要把 AI 真值写入 vars 或前端环境变量。
- Orca：`.env.local` 不自动复制到子 worktree，每个 worktree 独立配置；数据库/端口仍用生成的 `.env.worktree`。
- 线上：`.env.local` 不自动上传，分别为 web/jobs 的线上环境（production，带预发时另有 staging）配置 Cloudflare secrets。

构建/部署不执行支付同步，也不会把根 dotenv 真值注入前端代码或 Wrangler vars。Cloudflare Vite 插件会把 **它实际选中的变量**（可能来自 `.dev.vars.<env>` 等，不一定是 app 的 `.dev.vars`）写入 SSR 构建目录的 `.dev.vars`，供本地 `vite preview` 使用；构建预渲染时对其中缺失或为空的键用 `.dev.vars.example` 的假值补齐（非空值保留，唯一例外是构建进程里非空的 `APP_URL` 优先；只写构建产物，不改工作区文件，也不随部署上传，见 `apps/web/scripts/prerender-env.ts`）；该文件也是被忽略的本地密钥文件，Web 的 Turbo build 排除它以防共享缓存携带本地密钥；整个 `dist` 目录不应作为可公开分享的纯静态产物。`vite preview` 使用构建时的密钥快照，并非直接读取最新根 dotenv。配置详情见 [支付联通 runbook](./runbooks/p2-payment-integration.md)。

```
BETTER_AUTH_SECRET
GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
TURNSTILE_SECRET_KEY
ADMIN_STEP_UP_RESCUE          # 可选应急开关，平时不设置；见 runbooks/admin-step-up-rescue.md
RESEND_API_KEY_EAST / RESEND_API_KEY_WEST   # jobs；仅 EMAIL_TRANSPORT=resend 时必填，每站一个，各只能发该站 mail.<域名>
STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET
PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET / PAYPAL_WEBHOOK_ID
AI_GATEWAY_TOKEN             # 文本 AI 的 Gateway 鉴权；BYOK 必需
OPENAI_API_KEY / ANTHROPIC_API_KEY / GOOGLE_API_KEY / DEEPSEEK_API_KEY / OPENROUTER_API_KEY   # 可选：Provider 密钥放 Worker 而非 BYOK；DeepSeek、OpenRouter 配合 AI_TEXT_EGRESS=direct 时直连（#152）
FAL_KEY
MEDIA_WEBHOOK_SECRET          # 回调 URL 的 HMAC
R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY   # R2 S3 API 令牌，仅授权 FILES 桶，用于签发预签名上传/下载 URL
SENTRY_DSN
```

文本 AI 默认在 Cloudflare **AI > AI Gateway > 所用 Gateway > Provider Keys** 保存所用 Provider 的 API Key（`default` alias），并开启 Gateway 鉴权。Worker 端只保存 `AI_GATEWAY_TOKEN` secret 与下方 account/gateway vars；Gateway 在请求不含 Provider 授权头时注入 BYOK 密钥。可选地将 Provider 密钥存为对应 Worker secret，模型工厂再经 Gateway 传给 Provider；显式 Provider 授权头会优先于 BYOK。两种方式的 Gateway 鉴权均使用 `cf-aig-authorization: Bearer <AI_GATEWAY_TOKEN>`，token 需有 **AI Gateway Run** 权限。见 [Cloudflare BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)、[Gateway 鉴权](https://developers.cloudflare.com/ai-gateway/configuration/authentication/) 与 [AI 配置说明](./06-ai.md#gateway-与密钥)。

线上在 `apps/web` 目录通过 `pnpm exec wrangler secret put AI_GATEWAY_TOKEN --env production` 交互输入 Gateway token；该命令会创建新 Worker 版本并立即部署。采用可选方式时，用同一命令分别配置实际使用的 Provider secret。带预发的项目 staging 改用 `--env staging`，各环境独立配置。本地 `.dev.vars` 不会随部署上传；凭据只在交互输入或本地被忽略文件中填写，不出现在命令参数、提交或日志中。见 [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)。

Sentry 的 `SENTRY_DSN` 仅供 web/jobs 服务端上报，两个 Worker 的各线上环境 secret 分别配置；
`SENTRY_AUTH_TOKEN`、`SENTRY_ORG`、`SENTRY_PROJECT` 只用于 GitHub `production`（带预发时另有 `staging`）environment 的
source map 上传，不进入 Wrangler vars、Worker bundle 或浏览器。运行时必须同时有 DSN 与
`SENTRY_ENVIRONMENT=staging|production|smoke` 才初始化 SDK；顶层 development 与测试默认不发送。
本地一次真实事件的显式验证及凭据处理见 [Sentry runbook](./runbooks/sentry.md)。

### Vars（非敏感）
```
APP_URL
PAYPAL_ENV=sandbox|live          # 规划项；当前 P2 工厂固定 sandbox，不读取该变量
AI_GATEWAY_ACCOUNT_ID / AI_GATEWAY_ID
AI_TEXT_EGRESS=direct|gateway   # CF 缺省 gateway；DeepSeek 需逐块流式时设 direct（Gateway 会整段缓冲 DeepSeek SSE，见 06-ai）
R2_ACCOUNT_ID / R2_FILES_BUCKET   # 拼接 S3 兼容端点
TURNSTILE_SITE_KEY(前端公开)
EMAIL_TRANSPORT=log|resend|cloudflare  # jobs 的邮件发送通道，默认 log：只记录收件人与模板名、不调用外部服务（无发信配置时使用）
                                  # web 也需设置同值：只有 log 以外的通道时详批完成提示才提及「已寄信」，缺省按 log
# 发件人不由环境变量配置：按消息语言所属站点取 `<站点品牌> <noreply@mail.<规范域名>>`，回复地址为站点 supportEmail（`emailSender()`）
SENTRY_ENVIRONMENT=development|staging|production|smoke  # 服务端 SDK 开关；staging 在对应 Wrangler env 声明
APP_VERSION                      # CI 完整提交 SHA；jobs 通过 --var 注入，web 在 Vite 构建时固化
```

jobs 侧的邮件变量由 `@xuanxue/config` 的 `withEmailEnv()` 校验（`apps/jobs/src/env.ts`），`resend` 通道缺少任一站点 key（`RESEND_API_KEY_EAST` / `RESEND_API_KEY_WEST`）、`cloudflare` 通道缺少 `EMAIL` 绑定时，jobs 按变量名报错、整批不确认，由队列按 `max_retries`（5 次）重投；重试用完仍未修好时平台丢弃这些邮件，jobs 只留下每次的环境校验报错（各通道相同，没有额外保留）。这项校验对 jobs 全局生效：缺配置期间定时任务和其他队列也会一起报错，与 Resend 缺密钥时相同。三个通道之间不自动回退。

`EMAIL_TRANSPORT=cloudflare` 经 Cloudflare Email Sending 的 `send_email` 绑定 `EMAIL` 发信，不需要任何密钥；jobs 的 `wrangler.jsonc` 三个环境已声明该绑定（不限制发件地址），没开通发信时部署不受影响。启用步骤：

1. 两站的发件域名（`mail.<站点域名>`）都要在所在账号开通发信：`pnpm --filter @xuanxue/jobs exec wrangler email sending enable <域名>`，Cloudflare 自动添加退信子域的 MX / SPF / DKIM，域名没有 DMARC 时加 `p=reject`；用 `wrangler email sending list <域名>` 查开通状态。已有别的服务替该域名发信时，先核对它的邮件 SPF 或 DKIM 是否对齐：已对齐不用改；未对齐才临时把 DMARC 改成 `p=none`，对齐后再恢复到 `p=quarantine` / `p=reject`。
2. 给任意收件人发信需要 Workers Paid；Workers Free 只能发给已验证的收件地址。每账号每月含 3000 封，超出按量计费；新账号日额度共享（超额报 `E_DAILY_LIMIT_EXCEEDED`，不重试）。
3. jobs 与 web 设 `EMAIL_TRANSPORT=cloudflare`；发件人仍按站点取，不需要 `EMAIL_FROM`。

限制：

- 只允许事务邮件（验证码、找回密码、通知）。cloudflare 通道下 `newsletter` 邮件会被丢弃（不发送、不重试），并记 error 级日志 `email.transport_rejected`（含模板名）；开 newsletter 的站请用 resend 通道。
- 重试规则：官方的限流、服务内部错误、域名开通未完成三个错误码重试，其余错误码（含不认识的值，记为 `E_UNKNOWN`）不重试；没有错误码时，`TypeError`（官方说明为入参不符合接口）不重试，其他异常重试。失败只记固定的错误码摘要，不带原始错误，收件人和正文不会进日志或错误上报。
- 绑定没有幂等键，队列重试时可能重复投递同一封。
- 本地 `wrangler dev` 用模拟绑定，会在控制台显示收件地址和主题，正文存到本地文件并显示文件路径，本地只用测试收件人和测试数据（[本地发信模拟](https://developers.cloudflare.com/email-service/observability/local-development/sending/)）。
- 绑定名 `EMAIL` 会占用 jobs 里同名的变量或密钥；项目已有名为 `EMAIL` 的变量或密钥时先改名，否则部署时冲突。

出处：[Workers API 与错误码](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)、[发信绑定](https://developers.cloudflare.com/email-service/configuration/send-bindings/)、[域名开通](https://developers.cloudflare.com/email-service/configuration/domains/)、[价格](https://developers.cloudflare.com/email-service/platform/pricing/)、[额度](https://developers.cloudflare.com/email-service/platform/limits/)（核对于 2026-12-14）。

### Bindings

KV、R2、队列与 Hyperdrive 的 ID 由部署资源解析填入部署配置（§0「部署资源自动解析」）；限流 `namespace_id` 由项目分配。
```
HYPERDRIVE, HYPERDRIVE_CACHED     (Hyperdrive)
FILES                             (R2)
RELEASE_ASSETS                    (R2，仅 web：近几版构建文件，发版流程写入，见 §6)
CACHE                             (KV)
EMAIL                             (Send Email，仅 jobs；EMAIL_TRANSPORT=cloudflare 时使用)
RL_AUTH, RL_AI                    (Rate Limiting)
EMAIL_QUEUE, EVENTS_QUEUE         (Queues: web 为 producer，jobs 为 consumer)
AI_MEDIA_WORKFLOW                 (Workflows: 定义在 jobs，web 通过 script_name 绑定)
JOBS                              (Service Binding: web → jobs，可选)
AI                                (Workers AI，可选)
```

## 5. 部署与 CI（GitHub Actions）

```
PR:    install → biome check → typecheck → unit test (vitest-plugin) → build
       并行 e2e-smoke（两份）：临时 PG → migrate → 本地 vite dev → Chromium 冒烟
       → （可选，且 PR 不含新迁移时）部署预览版本
main:  以上；带预发的仓库另有 数据库迁移(staging) → 部署 staging → e2e (Playwright)
tag:   发布门禁 → production 审批 → 核对生产域名 → 解析部署资源（只查找） → 构建 jobs/web → 另存构建文件 → 数据库迁移 → 部署 jobs/web → 冒烟测试
```

**staging 自动发布**（只在模板与保留预发的项目中存在）：`.github/workflows/deploy-staging.yml` 跟随 main 上成功的 `CI`，检出该次 CI 的提交；也可在 main 上手动触发 `workflow_dispatch`。手动发布复用生产 CI 门禁：目标 SHA 必须有本仓库 main 上成功的 `CI` push 运行。仓库变量 `RELEASE_PHASE` 仅接受 `testing|live`，未设置按 `live`；`testing` 可绕过 CI，上线后仅手动选择 `bypass=hotfix` 并填写非空 `reason` 才能绕过。每次绕过都会输出 warning 与 Job Summary，记录类型、原因和触发人。发布使用 GitHub `staging` environment，`staging-deploy` concurrency 串行执行且不取消进行中的运行。PR 的 `ci.yml` 不引用 staging secrets，只操作临时 CI 数据库。

发布顺序为 install → 解析部署资源（`--apply`）→ 分享卡请求协议核对（同生产，不同或无法确认即停）→ Neon 迁移 → 构建 jobs、分享卡渲染 Worker 与 web → Sentry release / source map 上传 → 另存构建文件（§6）→ 部署 jobs → 部署分享卡渲染 Worker → 部署登录 Worker → 部署 web → 健康检查 → 线上版本核对（同生产）→ Playwright `staging` 项目 → finalize release。release 与两个 Worker 的 `APP_VERSION` 均为所检出提交的完整 SHA（`workflow_run.head_sha`，手动运行时为 `github.sha`），与 `/api/health.version` 一致。迁移通过 environment 的 `STAGING_MIGRATION_DATABASE_URL` 直连 Neon，以 `migrator` 执行；Cloudflare 认证使用 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`。健康检查每 5 秒轮询、最多 3 分钟，要求 200、`db.status=up`、`version` 等于目标 SHA；之后用 Chromium 检查首页、定价与一次随机邮箱注册。任一步失败即停止发布；资源解析失败时不迁移、不部署。解析脚本取自 main 的发布工具（与迁移脚本相同），以 `--root` 指向所检出的提交，只注入 Cloudflare 凭据。
production 在 deploy job 的构建前运行同一脚本的只读 plan，缺资源即失败；回滚到本功能之前的 tag 时脚本仍来自 main，旧 tag 的 web 按其 `wrangler.jsonc` 构建。

jobs 用 `wrangler deploy --config wrangler.deploy.json --env staging --dry-run --no-x-provision --outdir dist --var APP_VERSION:<SHA>` 构建；web 用 `CLOUDFLARE_ENV=staging WRANGLER_DEPLOY_CONFIG=wrangler.deploy.json APP_VERSION=<SHA> pnpm --filter @xuanxue/web build`（含产物检查），两个不可达的 Hyperdrive 占位连接保留。构建后 `sentry-cli releases new` 创建 release，分别对 `apps/web/dist/server` 与 `apps/jobs/dist` 执行 `sourcemaps inject`，再以 `--release <SHA> --dist web|jobs --validate --strict --wait` 上传。web/jobs 的独立 dist 避免同名文件冲突，并与各自 SDK 配置一致。上传经 `scripts/deploy/sentry-release.sh`：三项 Sentry secret 都没配时跳过并告警，只配一部分时报错；上传失败阻止部署；浏览器尚未接入 SDK，CI 在部署前删除 `dist/client` 下的全部 `.map`。SSR 与 jobs map 不在静态 assets 目录内。

部署直接使用注入后的产物：jobs 指定 `dist/index.js --config wrangler.deploy.json --no-bundle` 并再次传入版本 var；web 指定 Vite 生成的 `dist/server/wrangler.json --no-bundle`（包含 staging 绑定与 client assets 路径）。两条部署命令都带 `--no-x-provision --message <SHA>`。CI 不调用会重新构建的 `deploy:staging` 脚本。Sentry 认证只在上传与 finalize 步骤从 environment secrets 读取，PR CI 不上传。验收与失败排查见 [Sentry runbook](./runbooks/sentry.md)。


### 本地冒烟 e2e

合并前整套检查的 `e2e-smoke` 分两份与其他 job 并行运行，各用独立的 Postgres 17 服务，先初始化角色并应用现有迁移，再由 Playwright 启动本地 `vite dev`，运行 `playwright.smoke.config.ts` 列出的用例（分组、耗时与上限见 [CI 规范 §3](./ci.md#3-任务拆分与缓存)）；主流程用例覆盖注册进入个人空间、真实退出后密码登录、购买积分包、付款回调入账及重复投递不重复发积分。Chromium headless shell 按 Playwright 版本缓存；无 PR secrets，认证签名密钥在临时 runner 随机生成。

在已完成 Orca setup 的 worktree 中，确保本地 PG 已启动、认证 `.dev.vars` 按模板配置，且本 worktree 的 dev 端口空闲，运行：

```sh
pnpm --filter @xuanxue/db db:migrate
pnpm --filter @xuanxue/web exec playwright install --only-shell chromium
pnpm --filter @xuanxue/web test:e2e:smoke
```

夹具只接受 localhost 上的 `xuanxue_wt_*` 隔离数据库（CI 使用 `xuanxue_ci_e2e`），仅写入测试套餐，用户和付款通过应用产生。`smoke.vite.ts` 只在专用本地 dev 服务中替换 `createTestPaymentRuntime`，fake Provider 返回本地结账地址与确定的付款事件，复用真实支付服务与 Webhook 去重/入账管线。浏览器复用现有 Turnstile stub；Worker 的 siteverify 返回本地响应，其余外部 fetch 被阻止。五项支付凭据在 dev 子进程中清空，不复用已有服务，不访问 Stripe、PayPal 或 staging；该用例不代表真实平台联通验收。

失败时 CI 只上传 `apps/web/playwright-report/` HTML 报告，保留 7 天；此配置始终禁用 trace、video、截图，不上传 `test-results` 或服务端日志。其余离线 e2e 仍用 `pnpm --filter @xuanxue/web test:e2e`。

### 夜间全量测试

`.github/workflows/nightly.yml`（Actions 中的 **Nightly**）本项目每周日 UTC 19:00（北京时间周一 03:00）定时运行（仓库变量 `NIGHTLY_FREQUENCY=weekly`，见 [CI 规范 §8](ci.md#8-nightly)），每次同步模板合并进 `main`（改动 `.template-base.json`）后再跑一次，也支持 `workflow_dispatch` 手动触发（可只跑指定 job）；所有入口都仅运行 `main`。频率为省 GitHub Actions 用量而定，模板默认是每天。四个 job 独立执行，互不阻塞：

- `e2e`（矩阵，每项一个并行 job，时长上限见 [CI 规范 §8](ci.md#8-nightly)）：使用临时 Postgres 17。全量分两片 `full-1`、`full-2`，分别运行 `pnpm --filter @xuanxue/web test:e2e --shard=1/2`、`--shard=2/2`（按文件分片，`scripts/check-nightly.mjs` 守着每个编号恰好一次），采用默认 `playwright.config.ts` 的离线测试范围，不需要外部服务密钥；不包含 Stripe 专用测试、staging / production 项目及 `ai-chat-disconnect`（由 `chat-disconnect` 套件跑）。`subject-chat` 跑嵌入式对话配置；`two-factor` 跑开启两步验证的登录与个人资料页；`db-hang` 跑数据库挂起（接受连接不握手）时首页与定价页仍很快返回（`playwright.db-hang.config.ts`）；`pvuv` 用 `playwright.pvuv.config.ts`（启用 pvuv 的开发服务器、下载真实 f.js、上报在浏览器内拦截），所以它不进合并检查。
- `e2e-multi-tenant`：在 runner 的检出副本中用 `sed` 把 `template.config.ts` 改为 `multiTenant: true`，运行 `e2e/workspace.spec.ts` 与 `e2e/app-shell.spec.ts`，覆盖团队空间创建、邀请、成员管理与侧边栏工作区菜单（默认配置只覆盖单空间分支）；使用独立的 `xuanxue_wt_multi_tenant` 库。
- `create-project-verify`：运行 `pnpm test:create-project:verify`，验证生成项目的真实副本；衍生项目不包含该模板维护脚本，生成时去掉整个 job。
- `pvuv-fjs-check`：运行 `node scripts/check-pvuv-fjs.mjs`，只读下载 pvuv 的 `f.js`，核对固定的 SHA-256 与传输方式，不需要凭据。变化时按 [pvuv f.js 巡检](runbooks/pvuv-fjs.md) 核对后更新哈希。

失败时上传 Playwright report 与 trace，保留 14 天。job 失败或超时、被取消时，自动创建带 `nightly-failure` 标签的 issue；如果已有未关闭且带同标签的 issue，则追加评论。通知包含运行日期、未通过的 job（标明失败还是超时或被取消）和 Actions run 链接。

在仓库 **Actions → Nightly** 查看运行结果，先按失败 job 下载报告与 trace，再判断是界面或行为变化造成的过时断言，还是真实功能缺陷；修正断言或业务实现，不删除有效用例或增加 retry 掩盖失败。本项目用仓库变量 `NIGHTLY_FREQUENCY=weekly` 保持每周一次，不改文件。

**阶段二私有 PG 迁移**：CI 可运行 `cloudflared access tcp`（需要 §2 的公网主机名 + Access 备选方式）在本地开转发端口，再执行迁移；或通过 SSH 在生产服务器上执行迁移。

**迁移原则**：只做向后兼容的变更（先加字段/表 → 部署代码 → 再删旧字段），保证 web/jobs 滚动发布期间新旧代码都能运行。staging 与 production 共用 `node scripts/production/migrate.mjs`，强制 `lock_timeout=5s`、`statement_timeout=15min`；锁超时后停止部署。CI 用固定版本 `squawk-cli` 检查相对 base 新增的 SQL；例外必须用 squawk ignore 注释并在同一行说明原因，不修改历史 SQL 来隐藏风险。

Cloudflare 回滚先读取生产 `/api/health.version`，逐条检查当前版本相对目标 tag 新增的迁移。只有每条都声明 `-- rollback-safe: <旧代码仍兼容的具体原因>` 才允许回滚，否则向前修复。这项检查只在重发旧 tag 时自动运行；常规回滚只回滚 web，由维护者按同一规则核对，步骤见 [生产运行手册](runbooks/production-xuanxue.md#分享卡渲染-worker-的上线与回滚顺序)。该声明只说明 Worker 回退兼容性，不表示 SQL 可以反向执行。新迁移由协调者合并后统一生成并判断；worker 不生成迁移。

**生产部署顺序**：门禁 → production environment 审批 → 核对生产域名（不合格在迁移前停下）→ 分享卡请求协议核对（与线上渲染 Worker 不同或无法确认即停，生产未变）→ 构建 `apps/jobs`、`apps/share-renderer` 与 `apps/web` → source map 上传 → 迁移 → jobs → 分享卡渲染 Worker → 登录 Worker → web → 健康完整 SHA → 线上版本核对 → 只读冒烟。构建失败不执行迁移。线上版本核对（`scripts/deploy/verify-activation.mjs`，只读 Cloudflare API）要求 web 与 jobs（web 绑定了分享卡渲染 Worker、登录 Worker 时连同它们）的当前部署都只有这次上传的一个版本且占 100%，web `/api/health.workerVersionId`（`version_metadata` 绑定 `CF_VERSION_METADATA`，只回报版本 ID）与控制面一致；边缘传播有限次重试且有总时限，令牌被拒直接失败；回滚到还没有该绑定的旧 tag 时不探测健康接口的版本字段，只核对控制面（完整提交仍由健康检查核对）。生产仍要求 main 历史与审批（仓库带预发时另要求 staging 发布成功），CI 绕过不影响这些要求。`RELEASE_PHASE=live` 必须配置 Sentry DSN 与上传配置，`testing` 缺失仅在 warning 与摘要中提示。详见 [生产发布 runbook](./runbooks/production-neon.md#7-发布与回滚)。

## 6. 安全清单

- 所有 Webhook 验签；回调 URL 带 HMAC；验签失败记录并告警。
- 线上 Secrets 存 Wrangler secrets；本地真值文件 `.env.local`、app `.dev.vars` 与 SSR 预览 `.dev.vars` 均被忽略，不进 Git、前端资源或公开日志。只提交不含真值的 `.env.example` / `.dev.vars.example`。
- Turnstile + Rate Limiting 保护认证与 AI 接口。
- R2 桶不公开；下载经鉴权签发短期 URL。
- 服务端下载外部 URL 时限制域名白名单、大小与超时（防 SSRF）。
- 管理后台操作写 `audit_log`；模拟登录有明显提示并记录。
- 数据库最小权限账号；自建 PG 只经 Tunnel（Workers VPC 或 Access）访问，不开放公网端口；Neon staging 通过非 pooled TLS 直连，不使用默认 owner 作为 Worker 连接账号。
- 依赖更新：Renovate / Dependabot。

### 安全响应头与 CSP 上线

`apps/web/src/security-headers.ts` 是 Cloudflare / Node 共用的响应头策略。页面、API、Server Function、重定向与错误响应都补齐 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin`；只有 HTTPS 响应补 `Strict-Transport-Security: max-age=31536000; includeSubDomains`。已有同名头原样保留，错误响应也携带请求 ID。来源策略只带域名：地址里可能有令牌，见[产品分析](analytics.md#带令牌的地址)。

完整 CSP 只发送 `Content-Security-Policy-Report-Only`，其中 `frame-ancestors 'none'` 与 X-Frame-Options 一致；当前实际防嵌入由 X-Frame-Options 执行。脚本来源含同源与 Turnstile，表单允许 Stripe Checkout / Portal 跳转，R2 使用 `R2_ACCOUNT_ID` 拼接的精确下载 origin，Node 对象存储使用 `S3_ENDPOINT` 的 origin；Sentry 使用配置 DSN 的 ingest origin（目前 SDK 仅在服务端运行）。不使用全局 `*`。样式允许组件库实际使用的内联 style 属性。

浏览器端提前设置 Zod `jitless`，避免运行时编译与 Function 探测产生 CSP 违规。动态 SSR 为每个请求产生独立 nonce，路由器统一给主题和水合脚本加 nonce，SSR / 对话 API 流继续透传。预渲染静态 HTML 则对构建产物中的内联脚本计算 SHA-256 内容哈希，哈希按 HTML parser 的换行与 NUL 规范化规则计算，原始字节、缓存头及 ETag 保持不变；304 不替换缓存文档已有的哈希策略。
Cloudflare 配置 `ASSETS` 绑定、`assets.html_handling: "none"` 与 `assets.run_worker_first`（以 `apps/web/wrangler.jsonc` 为准）：只列必须先到 Worker 的预渲染 HTML、内容正文（`/_data/*`）、站点图标、`.txt`、`.xml` 与转义写法；登记的静态文件存在时由静态层直接返回（登记目录里的 `.html`、`.txt`、`.xml` 和带转义写法的地址仍先到 Worker，内容与缓存不变，每次请求多经一次 Worker），其余地址都到 Worker。地址与 HTML 文件的对应（`/about` 读 `about.html`、`/about/` 与 `/about.html` 307 到 `/about`）由 `src/server/cloudflare/assets.ts` 处理，与平台默认一致。HTML 请求先查预渲染内容，未命中再走 SSR，因此首页无需访问数据库也能携带安全头。Node 在 Nitro HTTP 外层为静态响应补安全头。

Cloudflare 直接返回以下静态资源，响应头由 [`apps/web/public/_headers`](../apps/web/public/_headers) 配置（构建产物里只有这一份 `_headers`，`apps/web/scripts/check-headers-output.mjs` 在 `pnpm build` 里检查，同时拦住 `/assets/` 下不带指纹的文件）。构建时该文件复制到 `dist/client/_headers`，Workers 只解析规则，不公开文件本身（[官方文档](https://developers.cloudflare.com/workers/static-assets/headers/)，2026-12-13 核对）。

- `/assets/*` 仅放文件名含内容哈希的构建资源，返回 `Cache-Control: public, max-age=31536000, immutable`，一年内回访无需重新验证。固定文件名的资源不放进 `/assets/`。
  静态目录里不存在的文件返回 `no-store` 的 404，不渲染页面（`src/server/static-files.ts`）。不要在 `run_worker_first` 里用 `!` 排除静态目录：`_headers` 只按路径生效、不分状态码，404 会带上一年缓存，发版时短暂取不到的脚本会被浏览器记住一年。发布后的只读冒烟会请求一个不存在的脚本核对。`check:legacy-paths` 另抽查各目录与转义写法。
  这项改动上线前的版本返回的 404 带一年缓存；已经记住它的浏览器不会再请求那个地址，要等文件内容变化、换了文件名才好（或由访客清除缓存）。
- **发版期间缺的构建文件**：发版后约一分钟新旧版本混用，每版只带自己的文件。部署流程在构建之后、部署任何 Worker 之前，
  用 `scripts/deploy/release-assets.mjs` 把 `/assets/` 下带指纹的文件（不含 source map）存进私有桶 `RELEASE_ASSETS`，失败或同名文件内容不同就停止发布，已存的文件不替换；
  Worker 在本版没有该文件时从桶里取（`src/server/cloudflare/release-assets.ts`），2 秒内完整读完才返回，否则仍是 `no-store` 的 404；
  每个实例同时最多 64 次桶读取，超过的直接 404。R2 故障时可手动发布并跳过这一步，见 [发版文件桶](runbooks/production-xuanxue.md#发版文件桶)。
  存文件与取文件从首个带该绑定的版本开始，它发布时线上旧版本还不会取，**从它的下一次发版起才完整有效**。
  桶用生命周期规则在上传满 120 天后删除（[官方文档](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)，2026-12-24 核对）。
  规则只看上传时间、不看是否在用，所以发版时把上次上传超过 30 天的文件重新上传，每版文件从最近一次发布起至少保留 90 天。
  当前版本自带全部文件，不依赖桶；连续 90 天不发版，或回滚后长期停发时，只影响下一次发版那一分钟的旧页面。
  这个桶会按期清空，不能放别的东西；规则由桶自己执行，不是代码里的批量删除，不在 [批量任务登记表](bulk-jobs.md) 登记。
- `/og/*` 的分享图缓存一天。`/fonts/share-card/*` 的字体内容稳定，沿用一年缓存。分享图和分享卡片字体均带 `noindex` 与 `nosniff`。
- `/geo/*` 的出生地切片（`/geo/places/v<版本>/<首字母>.json`，GeoNames CC BY 4.0）路径带数据版本，设一年 immutable 缓存、`noindex` 与 `nosniff`。

这些静态资源的 `Referrer-Policy: strict-origin` 由 `_headers` 的 `/*` 规则统一提供，新增静态目录自动带上。多条规则命中时 Cloudflare 会把同名头用逗号拼接，这个头只能写在 `/*` 一处，由 `apps/web/scripts/asset-headers.test.ts` 检查。

其他路径继续经过 Worker。预渲染 HTML、站点图标、robots.txt 与站点地图等固定地址不使用上述一年缓存。`public/` 下新增静态文件或目录时登记归属：直接公开的加进 `src/server/static-files.ts` 的 `STATIC_FILES`（要长期缓存的另在 `_headers` 写规则），要先过项目闸门的加进 `run_worker_first`；没登记的由 `apps/web/scripts/check-static-routing.ts` 在 `pnpm build` 里拦下并写明怎么改。同一检查也不许产物里有 `_redirects`（在静态层生效，绕过项目闸门，跳转写进 `project-gate.ts`）、没被 `.assetsignore` 排除的 `.dev.vars` 与 `wrangler.json`、同名的 `X` 与 `X.html`。

上线步骤：

1. 本地 `pnpm build` 后，用浏览器检查预渲染首页、登录与已登录对话页的主题、水合、导航和 CSP 违规事件；保留结果到私有证据库，并在 PR 中引用。
2. 在线上环境检查真实 Turnstile、对话流、R2 媒体预览及 Sentry 错误上报（新项目在首次正式发布的 `RELEASE_PHASE=testing` 阶段，结账跳转在开放收款后；带预发的项目在 staging）；按浏览器 `securitypolicyviolation` 事件 / 控制台定位策略外来源。当前未设置自动报告接收端，需主动收集浏览器事件。
3. 新增集成时只添加实际 origin，复测对应流程。Report-Only 无违规和功能验收通过后，再单独决定是否切换为强制 CSP；本次不切换。

## 7. 可观测性

| 维度 | 工具 |
|---|---|
| 错误 | Sentry（web + jobs，带 release 与 source map） |
| 日志 | Workers Logs（结构化 JSON，含 requestId、workspaceId、userId） |
| 流量 | Cloudflare Web Analytics；产品漏斗默认自建 Plausible，可选 PostHog，见 [埋点](analytics.md) |
| AI | AI Gateway 仪表盘 |
| 业务指标 | 管理后台：注册、付费转化、MRR、积分消耗、任务成功率（不含测试账号与管理员，[口径](analytics.md#9-后台统计口径)） |
| 数据库 | pg_stat_statements、导出器指标、备份状态 |

Sentry 只在服务端启用，接入 web fetch 与 jobs fetch / Queue / Cron / Workflow；事件经统一
`beforeSend` 脱敏过滤器处理，不采集邮箱、Authorization、Cookie、支付凭据或 AI 对话内容。
事件 release 为完整部署 SHA，dist 为 `web` 或 `jobs`，request ID 标签用于关联 Workers Logs。
生产 web/jobs 在 Wrangler 的 `env.production.observability` 开启日志并设 `head_sampling_rate: 1`。

events 消费失败达到 6 次或出现不可重试错误时进入 `xuanxue-events-dlq`（线上分别为
`xuanxue-events-dlq-staging`、`xuanxue-events-dlq-production`）。jobs 通过 producer 绑定直接转投不可重试消息，
确认发送成功后才 ack；死信消费者复用 `job_engine.message` 与 `job_engine.dead_letter`，
持久化原消息 ID、原队列、尝试次数、失败原因与时间，再直接发送运营告警，避免告警再次进入失败队列。
邮件队列继续沿用现有丢弃策略。队列创建、数据库最小授权和上线清单见
[生产 runbook §7a](./runbooks/production-neon.md#7a-events-死信队列与上线清单)。
管理员测试异常入口需新鲜的实时平台管理员会话、同源 POST 与后台审计；没有公开测试入口。
本地真实事件与线上可读堆栈的验收步骤见 [Sentry runbook](./runbooks/sentry.md) §3。

## 8. 延迟基线（Phase 0 实测 7.4，2026-10-03）

### 生产初测（2026-10-16，v0.1.0）

`https://<生产域名>/api/health` 顺序请求 40 次（间隔 1 秒），记录 Worker 内 `db.latencyMs`（Hyperdrive → Neon `aws-us-west-2`，非缓存连接）与 `cf-ray` 入口机房。全部入口为 LAX（开发机经美国西部出口）：

| n | min | p50 | p90 | p95 | max |
|---|---|---|---|---|---|
| 40 | 40 ms | 45 ms | 90 ms | 116 ms | 171 ms |

这是单一入口、默认放置下的健康探测往返，只作上线基线；Smart Placement 与显式放置对比需按下文 `scripts/probes/latency/` 部署临时探针 Worker（绑定生产 Hyperdrive、只读 `setting`），2026-10-18 用户决定移交派生项目按真实用户地域执行（原 `add-cloud-production-neon` 5.1，不属于模板验收）。

> **2026-10-03 实测时 staging 数据库在开发者本机，以下历史数据只证明「Worker → Hyperdrive → Workers VPC → Tunnel → 本机 PG」链路可用，不代表当前 Neon 或生产延迟。** 派生项目上线时按实际 Neon 区域与用户地域重新测量放置对比。

### 测试方法

可重复执行的探针在 `scripts/probes/latency/`（部署、运行、清理步骤见其 README）：

- 临时 Worker `probe-74-latency-{off,smart,eu,ap}`，代码相同，只有放置方式不同：关闭放置、Smart Placement、显式放置 `aws:eu-central-1`（实际执行于 FRA）、显式放置 `aws:ap-northeast-1`（实际执行于 NRT）。都绑定 `xuanxue-staging`（关缓存）。
- 每个 HTTP 请求新建一个 postgres.js 客户端（选项同 `createDb`：`max: 5`、`fetch_types: false`、`prepare: true`），对 `setting` 表顺序执行同一查询 `select value from setting where key = $1` 共 6 次，在 Worker 内计时：第 1 次为**首次建连**（新连接 + prepare），后 5 次为**复用连接**。
- 记录 `request.cf.colo`（入口机房）、Worker 内请求 `cloudflare.com/cdn-cgi/trace` 得到的 `colo`（实际执行机房）、响应头 `cf-placement`。
- **两个以上地区**：本机（经代理出口在美国西部）直接请求时入口固定为 LAX；另用两种方式让 Worker 在其他地区执行：① 显式放置（targeted placement）；② 由显式放置在 FRA / NRT 的探针 Worker 经 `/relay` 转发请求，使 off / smart 两个 Worker 的入口机房分别为 FRA、NRT。
- 每组 60 个请求（60 个首次建连样本、300 个复用连接样本），顺序执行。原始数据在 `scripts/probes/latency/results/`。

本机环境：两个 `cloudflared` 副本的 Tunnel 连接都注册在 LAX（`lax01/08/10/13`），即从 Cloudflare 看，数据库「位于」LAX；每次数据库往返都包含 LAX ↔ 开发者本机（经本机代理）这一段。

### 结果（Worker 内测得的数据库往返，单位 ms，p50 / p95）

| 入口机房 | 执行机房 | 放置 | `cf-placement` | 首次建连 | 复用连接 |
|---|---|---|---|---|---|
| LAX | LAX | 关 | — | 320 / 1576（第 1 轮）；482 / 501（第 2 轮） | 159 / 166；161 / 167 |
| LAX | LAX | Smart | `local-LAX` | 479 / 501 | 162 / 166 |
| LAX | FRA | 显式 `aws:eu-central-1` | `remote-FRA` | 704 / 911 | 312 / 398 |
| LAX | NRT | 显式 `aws:ap-northeast-1` | `remote-NRT` | 670 / 705 | 262 / 272 |
| FRA（经 relay） | FRA | 关 | — | 782 / 889 | 312 / 458 |
| FRA（经 relay） | FRA | Smart | `local-FRA` | 786 / 938 | 314 / 323 |
| NRT（经 relay） | NRT | 关 | — | 695 / 851 | 264 / 281 |
| NRT（经 relay） | NRT | Smart | `local-NRT` | 694 / 726 | 264 / 277 |

对照组（`prepare: false`）：LAX 执行时首次 323 / 377、复用 319 / 347；FRA 执行时首次 630 / 727、复用 621 / 719。

所有测量与预热（Smart Placement 预热约 3,500 个请求）中没有失败请求。

### 结论

1. **链路可用**：LAX、FRA、NRT 三个执行位置经 Hyperdrive（关缓存）查询本机 `xuanxue_staging` 均成功。
2. **单次往返由「执行机房 → Tunnel 接入点（LAX）→ 本机」决定**：LAX 执行约 160 ms（几乎全部是 LAX ↔ 本机），FRA 约 310 ms，NRT 约 265 ms；不同执行位置之间的差值（约 +150 / +105 ms）就是执行机房到 LAX 的距离。
3. **Smart Placement 在本场景下没有效果**：入口为 LAX 时决定为 `local-LAX`（本来就在 Tunnel 接入点，合理）；入口为 FRA / NRT 时，在约 70 分钟、约 3,000 个请求后仍为 `local-FRA` / `local-NRT`，没有把 Worker 移到 LAX，延迟与关闭时相同。原因未查实，可能是：Smart Placement 主要依据 `fetch` 子请求的耗时，而 Hyperdrive 走的是 TCP socket；探针每个请求还有一次发往本地机房的 `fetch`（trace），可能把判断拉向「留在本地」；流量规模较小。
4. **首次建连的额外开销来自 prepare，而不是与 Hyperdrive 建连**：`prepare: true` 时首次查询约 2–3 次往返、之后每次 1 次往返；`prepare: false` 时每次查询都是约 2 次往返。首次查询是 2 次还是 3 次往返在两轮测量之间不同（LAX 第 1 轮 320、第 2 轮 482），原因未查实（可能与 Hyperdrive 到源站的连接池状态有关）。

### 对设计的影响（建议）

- 往返次数以 §2「查询往返次数」为准：上面的测量用的是 `$client` 模板，且早于 2026-12-25 的依赖补丁；Drizzle 查询当时每条都是 2 次往返，补丁后带普通参数的 Drizzle 查询 1 次。
- 请求内顺序执行的查询次数直接放大延迟（阶段一每次约 160–310 ms）。后续 change 应尽量合并查询（CTE、`returning`、一个事务内少次往返），避免在一个请求中串行多次读库；这一点在阶段二数据库离用户较远时同样适用。
- 不依赖 Smart Placement 把访问数据库的 Worker 移到数据库附近。阶段二若用户与数据库不在同一地区，建议对以数据库为主的 Worker 评估显式放置（`placement.mode = "targeted"`，`region` 或 `host` 指向数据库所在地区），并在阶段二重新测量本基线后再决定。

### 登录放在数据库旁边

2026-12-24 本机逐次计数：Google 首次注册连同发积分，返回前要串行查库 99 次，老用户 Google 登录 24～26 次，验证码登录 22～24 次。web 在访客附近执行时每次都跨洋；在数据库旁边按每次 15 ms 算，首次注册约 1.8 秒，老用户约 0.5 秒。

- **做法**：web 的同一份构建产物再部署一份（登录 Worker，`xuanxue-web-auth-<env>`），`placement.region = aws:us-east-1`；web 经服务绑定 `AUTH_NEAR_DB` 把登录、注册、第三方回调和其他扣防刷额度的认证接口（发验证码、用验证码验证邮箱、找回与重置密码）转过去，跨洋只走一趟。公开页面和其他接口仍在访客附近执行。放置只对默认导出的 `fetch` 生效，所以走 HTTP 而不是 RPC（[placement 文档](https://developers.cloudflare.com/workers/configuration/placement/)，2026-12-24 核对）。
- **转发清单**：`runsNearDatabase`。扣 `RL_AUTH` 额度的接口直接取自 `packages/auth/src/protection.ts` 的两份清单，两步验证的第二步除外：带着会话提交时要先核对会话（封禁、模拟登录直接拒绝，不扣额度）再做防刷检查，整个接口留在 web，先后与错误码才不变；开了两步验证的项目，第二步仍要跨洋查库。登录 Worker 仍接受旧版 web 转来的第二步，单独回滚 web 不受影响。不扣额度的接口仍在访客附近执行：改资料、切换空间、退出，以及点邮件链接验证邮箱（`/verify-email`，本站关闭的魔法链接同理）；后者验证后同样发积分，只是没有搬到数据库旁边。
- **防刷检查在 web 做**：转发前先在 web 用同一个认证实例走一遍入口检查（`checkAuthEntry`：IP 额度 → 带账号标记时核对会话 → 人机验证 → 邮箱额度），通过才转发，内部请求带 `checked` 标记，登录 Worker 不再重复。没有标记时（旧版 web 转来的）登录 Worker 自己检查。
  - 原因：限流绑定按运行实例计数，实例之间在后台慢慢同步（[官方文档](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/#accuracy)，2026-12-25 核对）。2026-12-25 在 Cloudflare 上实测，每 60 秒 10 次的限额，同一访客逐个尝试：在 web 执行时放行 11 次后开始拦；转到登录 Worker 后请求散到十几个实例，60 次都不拦，400 次放行约 200 次。
  - 除带账号标记的发验证邮件外，检查不查库；那个接口在 web 多查一次会话，多跨洋一趟。
- **会话副本**：验证邮箱、重置密码在登录 Worker 改写会话的 KV 副本，访客附近最多 60 秒仍是旧副本。认证库读到副本时本来就要查一次库，现在直接用查到的当前值，旧副本不起作用（`packages/auth/test/session-copy-regions.test.ts`）。应用页面一直以数据库为准，不读副本。
- **配置**：`scripts/deploy/auth-worker-config.mjs` 从 `apps/web/dist/server/wrangler.json` 推出 `wrangler.auth.json`（去掉域名与静态资源，加放置和 `AUTH_WORKER=true`）。没有路由和 workers.dev，外部访问不到；除 web 约定的内部格式外一律 404。
- **密钥**：登录 Worker 不存任何密钥。登录要用的几项由 web 随每次请求带过去，密钥仍只有 web 一份，轮换照旧。
- **访客信息**：IP、Host、国家、Cookie 等请求头整份放在内部请求的正文里，登录 Worker 按原请求处理，归因与日志不变，两边日志用同一个请求 ID。
- **故障**：没有绑定时（本地开发、旧版本）在 web 里就地执行。有绑定但调用失败时登录返回 500，不就地重做：授权码与验证码只能用一次。公开页面不受影响。
- **中途断开**：web 与登录 Worker 都把登录处理交给 `ctx.waitUntil`，访客断开后仍会做完，平台最多再等 30 秒（[Context 文档](https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil)，2026-12-24 核对）。同一天在 Cloudflare 上实测：都不登记时，断开后约 0.5 秒两边一起中止；登记后两边都做完。本机 `wrangler dev` 不模拟断开取消，测不出来。
- **发积分的时限**：登录返回前最多等 3 秒（多笔合计，`apps/web/src/server/auth.ts`）。账户锁被占住或数据库慢时先返回登录结果，记 `credits.sign_in.deferred`；发放本身也登记到 `ctx.waitUntil` 继续，没办成的注册赠送由下次登录补。
- **放置地区**：选到数据库往返最短的，不是与 Neon 同名的。2026-12-24 用临时探针（已删除）在预发 Hyperdrive 上实测 `select 1` 的中位往返：

  | 放置 | 实际机房 | 每次查库 |
  |---|---|---|
  | `aws:us-east-1`（采用） | IAD | 13–18 ms |
  | `gcp:us-east5` | CMH | 25–46 ms |
  | `aws:ca-central-1` | YUL | 33–34 ms |
  | `aws:us-east-2` | ORD | 36–42 ms |
  | 不放置（入口 LAX） | LAX | 95 ms |

  换数据库地区时重测，再改 `scripts/deploy/auth-worker-config.mjs` 的 `AUTH_WORKER_REGION`。
- **核对**：发布冒烟请求 `/api/auth/ok`，响应头 `Server-Timing` 的 `auth` 项是转发耗时，`desc` 是执行机房（如 `remote-IAD`）。
