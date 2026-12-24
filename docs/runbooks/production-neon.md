# Neon production 操作与验收

生产使用独立的 Neon 项目与数据库（带预发的项目不与 staging 共用），计划、区域、备份保留期和预算由项目负责人选择。本文自包含建库、受限角色、权限迁移、Hyperdrive、备份与发布门的全部步骤。示例资源名由生成器改为本项目名称；资源 ID、账号、域名与凭据由项目自身配置。


## 1. 项目

核对组织与区域，创建独立项目 `xuanxue-production`、Postgres 17（与 staging 同一主版本即可；逻辑备份按服务器主版本选导出工具，新建项目用 18 也可以。本项目的 `scripts/production/verify-restore.mjs` 从 `SOURCE_DATABASE_URL` 读取生产实际主版本，不用常量 `PRODUCTION_PG_MAJOR`，改版本不需要改脚本）、数据库 `xuanxue_production`；确认默认分支与非 pooled endpoint，不从 staging 复制资源 ID 或凭据。以下参数先由项目负责人选择，`--no-secrets` 避免输出密码：

```sh
neonctl projects create --org-id "${NEON_ORG_ID:?选择本项目组织}" --name xuanxue-production \
  --region-id "${NEON_REGION_ID:?选择本项目区域}" --pg-version 17 \
  --database xuanxue_production --role neondb_owner --no-secrets --output json
```

核对项目与默认分支归属，将 endpoint、数据库 owner、PITR 与计算配置记入本项目私有运维记录。


## 1a. 生产域名

核对本项目生产域名的 Zone、DNS 占用、账户权限及 TLS。web `env.production.routes` 使用 `custom_domain: true`，`APP_URL` 与实际 HTTPS 域名一致，发布流水线的 `PRODUCTION_URL` 也是同一个主域；两处地址都逐字写成 `https://<小写主机名>`（不带末尾斜杠、端口、路径、问号、井号或末尾点——部署后的健康检查和站点隔离检查按这个写法拼地址、比主机），`routes` 的域名同样小写、不带末尾点。新项目生成时自定义域名和 `PRODUCTION_URL` 是占位值，`APP_URL` 按 `--domain` 写入，上线前核对它是否就是生产主域；需要 www 跳转时，`routes` 可再加主域对应的裸域或 www 一条。生产发布第一步（`scripts/production/check-production-domain.mjs`）发现占位、写法不对、缺主域路由或彼此不一致会在迁移前失败，此时不需要回滚；已有同名 DNS 记录先核对用途，不直接覆盖。CI token 需有目标 Zone 的 Workers Routes 权限及实际资源所需账号权限。

域名同时用于 Google/GitHub OAuth 回调 `/api/auth/callback/<provider>`、Turnstile 允许的 hostname、支付 webhook `/api/billing/webhooks/<provider>`、生产只读冒烟 URL 与文件桶 CORS。邮件发件域在服务商验证，按要求设置 SPF/DKIM 等 DNS 记录。带预发的项目 staging 使用独立 URL 与测试凭据。


## 2. 受限角色与凭据

Neon Console / CLI / API 创建的角色自动成为 `neon_superuser` 成员，受限业务角色必须用 SQL 创建并显式授权（[Neon 角色文档](https://neon.com/docs/manage/roles)，2026-12-18 核对）。不对已有项目盲目重建同名角色；已有资源覆盖、删除由项目负责人决定。

1. 通过受保护的临时凭据，以默认 owner 直连 `xuanxue_production`，先核对 `current_user = neondb_owner`、`current_database() = xuanxue_production`，确认三角色尚不存在。
2. 以 SQL 创建三角色（密码按下方「Neon 密码设置」经 stdin 设置，不写进 SQL 文件、命令参数或历史）：

```sql
CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE readonly LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT migrator TO neondb_owner;
ALTER DATABASE xuanxue_production OWNER TO migrator;
REVOKE migrator FROM neondb_owner;
```

3. 以 `migrator` 重连，按 §3 执行 `infra/local/initdb/02-db-grants.sql`，令 public schema owner 与默认权限归属 migrator。核对三角色高权限 flags 均为 false，且 `pg_has_role(rolname, 'neon_superuser', 'MEMBER')` 均为 false；不把 `neon_superuser` 设为数据库 owner。不在 Neon 执行含本地密码的 `01-roles.sql`。

> **必做，别漏：给 readonly 授 `pg_read_all_data`。** 生产逻辑备份以 readonly 导出，没有这一步每日备份会因 `permission denied for schema drizzle` 失败。以 `neondb_owner` 执行一次并回读：
>
> ```sql
> GRANT pg_read_all_data TO readonly;
> SELECT pg_has_role('readonly', 'pg_read_all_data', 'member');  -- 应为 t
> ```
>
> `pg_read_all_data`（PG14+ 内置）可读全部 schema 与序列，仍不能写。开启每日备份（仓库变量 `PRODUCTION_BACKUP_SCHEDULE=true`）前先手动跑一次备份任务确认成功。
>
> 本项目当前没有开启每日备份，生产 `readonly` 暂未授 `pg_read_all_data`；开启每日备份时再执行上面的授权并回读。

**Neon 密码设置**：Neon 控制面拒绝预先计算的 SCRAM 校验值（`ALTER ROLE ... PASSWORD 'SCRAM-SHA-256$...'` 返回 `Neon only supports being given plaintext passwords`），psql `\password` 同样在客户端加密，因此不可用。设置方式：脚本用 `crypto.randomBytes(32)` 生成 64 位十六进制密码，`ALTER ROLE ... PASSWORD '<明文>'` 只经 psql **stdin** 与 TLS 发送；连接参数通过 `PG*` 环境变量传入，连接串与密码不出现在命令参数、shell 历史或输出中。默认 owner 连接串由 `neonctl connection-string main --role-name neondb_owner` 取得后只在脚本内存中使用。

三个非 pooled 直连 URL（`sslmode=require`）保存在当前 checkout 被忽略的 `.env.production-neon`（600），键名 `NEON_MIGRATOR_URL`、`NEON_APP_URL`、`NEON_READONLY_URL`。该文件只用于运维与恢复演练；CI 迁移凭据按 §6 写入 GitHub `production` environment。

连接串含口令，不能直接作为 `psql` 参数（会出现在进程列表里）。先把它拆成 `PG*` 环境变量再运行 `psql`；连接串只经环境变量进入 node，导出语句由 `eval` 直接读取、不显示：

```sh
set -a; . ./.env.production-neon; set +a
# 用法：pg_as <保存连接串的变量名>；只影响当前 shell，用完可开新终端
pg_as() {
  eval "$(URL_VAR="$1" node -e '
    const u = new URL(process.env[process.env.URL_VAR])
    const q = (v) => `'"'"'${String(v).replaceAll("'"'"'", "'"'"'\\'"'"''"'"'")}'"'"'`
    const env = { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
      PGSSLMODE: u.searchParams.get("sslmode") || "require" }
    for (const [k, v] of Object.entries(env)) console.log(`export ${k}=${q(v)}`)')"
}
pg_as NEON_MIGRATOR_URL
psql -X -w -c 'select current_user, current_database()'   # 应为 migrator | xuanxue_production
```

## 3. 权限与迁移验证

以 migrator 执行权限脚本与迁移：

```sh
pg_as NEON_MIGRATOR_URL   # 见 §2
psql -X -w -v ON_ERROR_STOP=1 -f infra/local/initdb/02-db-grants.sql
psql -X -w -c '\dn+ public'
MIGRATION_DATABASE_URL="$NEON_MIGRATOR_URL" pnpm --filter @xuanxue/db db:migrate   # 连接串经环境变量传入，不进参数
psql -X -w -c 'select count(*) from drizzle.__drizzle_migrations'
```

若 Neon 拒绝权限语句，停止并核对角色来源、owner 与授权，由默认 owner 修复必要授权；不改 SQL 的本地与 CI 行为。核对数据库和 public schema owner 均为 migrator，app/readonly 只有预期权限，三角色高权限 flags 与 `neon_superuser` 成员身份均为 false。

迁移记录数应等于 journal 条目数。app 建表、修改审计日志与 readonly 写业务表均应被拒绝；每次权限探测使用独立事务并 ROLLBACK。billing 启用时仅在确认目标库、角色和支付模式后 seed / sync；验证完成不自动接入 live 支付。


## 3a. Hyperdrive

名称以 `pnpm deploy:resources --env production` 计划输出为准（部署资源解析只按约定名称查找）：创建 `xuanxue-hyperdrive-production`（关闭缓存）与 `xuanxue-hyperdrive-cached-production`（开启缓存，默认 `max_age` 60 秒），两者都连接 app 角色、`xuanxue_production`、非 pooled 直连与 `sslmode=require`。通过已登录的 Cloudflare 控制台输入连接串，或在本机提供 `HYPERDRIVE_APP_URL` 后运行 `pnpm deploy:resources --env production --apply --allow-production --create-hyperdrive`（连接串不进命令参数和输出）。回读只记录资源 ID 与缓存配置；`HYPERDRIVE` 用关缓存配置，`HYPERDRIVE_CACHED` 用开缓存配置。缓存默认值见 [Hyperdrive 查询缓存](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/#default-cache-settings)（2026-12-18 核对）。

## 4. 项目设置与预算

按恢复目标选择 PITR 保留期、计算上下限与缩容策略，核对当前计划支持范围和组织内其他项目的计费影响。价格与配额以当前平台计划为准。

### 上线前成本基线（必须遵循）

没有真实用户时，数据库应能缩容到零。某项目（2026-11）曾因固定 1 CU 加五分钟 Cron 全天常驻，算力约 $76/月；按本基线用同期流量模拟约 $9/月。

1. **算力**：创建项目后立即把 endpoint 与项目默认值都改为 0.25–1 CU（新建项目可能默认固定 1 CU），`suspend_timeout_seconds` 保持 0（平台默认 5 分钟）；staging 上限不超过 2 CU。
2. **Cron**：开放支付或有真实用户依赖定时任务之前，production 使用 `CRON_PROFILE=reduced`（半小时）。五分钟心跳等于五分钟缩容窗口，数据库永远停不下来。恢复时显式写 `CRON_PROFILE=default` 并同步 `triggers.crons`；`scripts/production/check-wrangler-envs.mjs` 校验两者一致。
3. **扫描流量**：匿名请求的 404 也走 SSR 并读设置，所以每个生产 zone 都配一条 Cloudflare WAF 自定义规则（Block）拦截扫描路径，请求到不了 Worker：

   ```
   (lower(http.request.uri.path) contains "/wp-"
    or lower(http.request.uri.path) contains "wlwmanifest"
    or lower(http.request.uri.path) contains "xmlrpc"
    or ends_with(lower(http.request.uri.path), ".php")
    or lower(http.request.uri.path) contains "/.env"
    or lower(http.request.uri.path) contains "/.git")
   and not cf.client.bot
   ```

   只按路径拦截。不要按 User-Agent 或机房 IP 封禁，也不要开启 Bot Fight Mode、Block AI bots，否则会误伤搜索引擎和大模型爬虫。配置后确认首页、博客与 `robots.txt` 仍返回 200。
4. **轮询**：`/api/health` 每次都查库，只用于发布验证和低频人工检查，不接高频外部监控，也不让 agent 循环调用。验收结束关闭后台页面，已登录页面的轮询同样会让数据库常驻。前端新增轮询必须在 `document.hidden` 时暂停（参照通知与公告横幅）；间隔不长于设置 KV 缓存 TTL（60 秒）的轮询每次都会穿透到数据库。2026-11 模板的预发库曾因四个遗忘的后台标签页每分钟读公告而全天常驻（约 6 CU-h/天）。
5. **复核**：发布后一周内查看 Neon Usage；运行时长接近 24 小时/天时，先查清是谁在唤醒，再考虑调整配置。


## 5. 逻辑备份存储与加密

> xuanxue 生产目前没有按本节建桶和开启每日备份（使用者 2026-12-06 决定暂不补），现状见 [restore §1](./restore.md#1-现在能用的恢复来源2026-12-06-核对)。

创建与用户文件桶分离的私有备份桶，关闭公开访问：

```sh
pnpm --dir apps/web exec wrangler r2 bucket create xuanxue-production-backups
```

在 R2 配置并回读保留策略，例如 Bucket Lock `retain-30d`（全部前缀，30 天不可删除/覆盖）、生命周期 `expire-35d`（35 天过期，晚于锁定期）、中止未完成分片。保留期按项目恢复目标确认，调整时保持生命周期晚于锁定期。备份 S3 token 仅授权此桶对象读写，与文件桶 token 分开。

生成本项目独立 age 密钥，私钥目录 700、文件 600，私钥不进入仓库或 CI：

```sh
install -d -m 700 "$HOME/.config/xuanxue"
(umask 077; age-keygen -o "$HOME/.config/xuanxue/production-backup.agekey")
age-keygen -y "$HOME/.config/xuanxue/production-backup.agekey"
```

仅将最后命令输出的公钥写入 `BACKUP_AGE_RECIPIENT`，私钥保存两份离线副本；验证一次加解密往返和离线副本恢复。备份上传前 age 加密，数据库只读角色授权见 §8；备份/恢复脚本与演练见 [restore](restore.md)。


## 6. GitHub environments

| environment | 保护与允许的 ref | 配置 |
|---|---|---|
| `production` | 项目负责人审批，允许 tag `v*` 与分支 `main`（手动入口）；按团队情况设置审批人与自审策略 | secrets：`PRODUCTION_MIGRATION_DATABASE_URL`（migrator 非 pooled TLS）、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`；live 阶段另需 `SENTRY_DSN`、`SENTRY_AUTH_TOKEN`、`SENTRY_ORG`、`SENTRY_PROJECT` |
| `production-backup` | 仅分支 `main`，定时备份不等待交互审批 | secrets：`PRODUCTION_READONLY_DATABASE_URL`（readonly 非 pooled TLS）、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`；variables：`BACKUP_BUCKET=xuanxue-production-backups`、`BACKUP_AGE_RECIPIENT`、`R2_ACCOUNT_ID` |

`backup-production.yml` 还由仓库 variable `PRODUCTION_BACKUP_SCHEDULE=true` 控制定时运行，完成首份备份与恢复演练后再启用。`BACKUP_BUCKET` 为备份桶，不是用户文件桶。

Cloudflare token 按实际部署资源配置账号权限和目标 Zone 的 Workers Routes 权限。先只读验证 token 归属、资源访问与 R2 列桶，再写入 environment；首个 API token / R2 S3 凭据由用户在平台控制台创建。

只在真实终端交互执行 `gh secret set <NAME> --env <environment>`，或从权限 600 文件经 stdin 写入 `gh secret set <NAME> --env <environment> < <文件>`；自动化调用必须提供非空 stdin，真值不进入 argv、输出或历史。用 `gh secret list --env <environment>` 只核对名称。生产 secrets 不放仓库级；PR CI 与 staging 作业使用各自 environment。


## 7. 发布与回滚

仓库变量 `RELEASE_PHASE` 仅取 `testing` 或 `live`，未设置按 `live`。测试阶段可以绕过 CI；正式上线后只有紧急修复可绕过。CI 必须是本仓库 `main` 分支上同一完整 SHA 的成功 `CI` push 运行，PR 检查不算。生产始终要求目标 tag 的提交在 main 历史上并经 `production` environment 审批；仓库带预发（`deploy-staging.yml` 与 web / jobs 两份 `env.staging` 齐全；只有一部分时门禁报错）时还要求该提交已成功发布 staging。这些条件不能绕过。新项目不带预发，首次正式发布在 `testing` 阶段进行，按 [上线卡点](launch-gate.md#正式环境首次上线核对) 逐条核对后再切 `live`。

正常发布：对已验证的提交推送 `v*` tag。批准后先核对生产域名（自定义域名、`APP_URL` 与 `PRODUCTION_URL` 一致且不是占位值），再只读解析部署资源（缺资源即失败、不创建，见 `docs/07-infrastructure.md` §0），再核对分享卡请求协议（项目改动，见 [生产运行手册](production-xuanxue.md#分享卡渲染-worker-的上线与回滚顺序)），再依次构建 jobs/分享卡渲染 Worker/web、上传 source map、另存构建文件、迁移、部署 jobs、部署渲染 Worker、部署登录 Worker、部署 web、校验 `/api/health` 完整 SHA，再核对线上版本（`scripts/deploy/verify-activation.mjs`：web、jobs、分享卡渲染 Worker 与登录 Worker 当前部署都只有这次上传的版本、占 100%，`/api/health.workerVersionId` 与控制面一致，最多 6 次、总时限 2 分钟，令牌被拒直接失败），最后执行只读 Playwright 冒烟。核对失败时按日志的「排查」提示处理：多个版本分流说明有人做过灰度没收尾，版本不符说明部署后又被别的部署覆盖，健康接口不一致先看自定义域名是否绑到了别的 Worker；查清后重跑本次发布或按下文回滚。回滚到还没有 `version_metadata` 绑定的旧 tag 时，核对不探测健康接口的 Worker 版本字段（边缘上可能还是上一版回报的 ID，会误报），只核对控制面，并在日志留一条 warning；旧 tag 的完整提交照常由健康检查核对。两个构建产物保留在同一 job，构建失败不会触及数据库。live 阶段缺少 `SENTRY_DSN` 或 source map 上传配置会在迁移前失败；testing 只发 warning 并写摘要。GitHub production DSN 用于发布门禁，web/jobs 的运行时 `SENTRY_DSN` secrets 也必须分别配置，发布门禁不代替实际事件验收。

常规回滚先只回滚 web，不重发整条 tag，步骤见 [生产运行手册](production-xuanxue.md#分享卡渲染-worker-的上线与回滚顺序)。重发旧 tag 会连同 jobs、分享卡渲染 Worker 与登录 Worker 一起重新部署，只适用于协议相容的 tag。

手动操作从 **main 的当前工作流** 运行并指定目标 tag，避免旧 tag 自带的旧工作流缺少新检查。`production` environment 的 deployment branches/tags 需同时允许 `main` 与 `v*`，保留必需审批人。维护者应先确认目标 tag 与摘要中的解析 SHA 一致。

```sh
# 重发整条 tag，仍需 CI 与审批（带预发的仓库还需 staging）
gh workflow run deploy-production.yml --ref main -f tag=vX.Y.Z
# 紧急修复（绕过 CI），生产仍需审批
# 带预发的仓库先部署同一 main SHA 到 staging
gh workflow run deploy-staging.yml --ref main -f bypass=hotfix -f reason='修复正在发生的生产故障，关联事件编号'
gh workflow run deploy-production.yml --ref main -f tag=vX.Y.Z -f bypass=hotfix -f reason='修复正在发生的生产故障，关联事件编号'
```

每次 CI 绕过都有 `::warning` 和 Job Summary，记录 `testing` 或 `hotfix` 类型、原因及 `github.actor`。testing 未填写原因时摘要会使用测试阶段说明；live 的 hotfix 原因必须非空。不得把 testing 长期当作上线后的发布通道。

重发旧 tag 时，工作流读取当前生产 `/api/health.version`，比较当前版本与目标 tag 的迁移文件。每条新增迁移必须在**当前生产提交**中有 `-- rollback-safe: <具体原因>`，否则部署前失败并改为向前修复。只新增表、可空列等且旧代码仍兼容时才能标注；删除/改名字段、增加旧写入无法满足的非空约束等不得标注。只回滚 web 时没有这道自动检查，由维护者按同一规则核对。旧生产提交未带声明时会保守阻止跨迁移回滚；后来补注释不会追溯改变旧提交。历史 `0003`（变更约束）、`0004`（原非空列可为 null）与 `0009`（撤销权限）未声明安全，禁止自动跨越。该检查只允许回退 Worker，schema 与数据不回退；数据恢复按 [restore](restore.md)。

各环境共用 `node scripts/production/migrate.mjs`，连接启动参数强制 `lock_timeout=5s`、`statement_timeout=15min`，避免等锁长期阻塞。CI 以固定版本 `squawk-cli@2.67.0` 检查相对 base 新增的迁移，危险 SQL 会阻断 PR。依赖来源核对为 [sbdchd/squawk 官方仓库](https://github.com/sbdchd/squawk) 的 [npm 包 squawk-cli](https://www.npmjs.com/package/squawk-cli)，该版本 publisher 为 `sbdchd`，maintainers 为 `sbdchd` / `cdignam`。例外按 [原生 ignore 语法](https://squawkhq.com/docs/cli/) 在同一行写原因，例如下列空表上的已评审索引；迁移在事务内执行，`CONCURRENTLY` 需要另行规划，不盲目照搬建议。不要为回滚执行反向 SQL。

```sql
SET lock_timeout = '5s';
SET statement_timeout = '15min';
-- squawk-ignore require-concurrent-index-creation -- reason: table is empty before first deployment
CREATE INDEX example_idx ON example_table (id);
```

本地只读冒烟：`PRODUCTION_URL=<URL> pnpm --filter @xuanxue/web exec playwright test --project production`。

## 7a. events 死信队列与上线清单

合并后由协调者在确认 Cloudflare 账号后创建两个独立队列，资源名称必须与 jobs 的对应 Wrangler 环境一致；此步骤不由 worker 执行。Queues 的死信配置放在原队列 consumer 上，详见 [Cloudflare 死信队列文档](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/)。

```sh
# 带预发的项目另建 staging 的：wrangler queues create xuanxue-events-dlq-staging --env staging
pnpm --dir apps/jobs exec wrangler queues create xuanxue-events-dlq-production --env production
```

随后部署 jobs，使 `xuanxue-events-staging|xuanxue-events-production` 的 `dead_letter_queue` 与 `EVENTS_DLQ` producer、死信 consumer 同时生效。认证邮件不加 DLQ。不可重试和达到尝试上限的错误用信封保留真实错误、原队列、原 ID 与失败时间，投递成功后确认原消息；原生 DLQ 同时保留意外消费者失败的落点。死信落库或告警失败时继续重试，运营告警直接发渠道，避免循环进入 events。

Cloudflare 过去只授权 public schema；复用 job-engine 死信表前，在每个线上环境各以 migrator 对已迁移的目标库授予最小权限（不调用 Node/DBOS 迁移，也不授予 app DDL）：

```sql
GRANT USAGE ON SCHEMA job_engine TO app;
GRANT SELECT, INSERT ON job_engine.queue, job_engine.message, job_engine.dead_letter TO app;
```

上线前逐项核对：

- 两个 DLQ 已创建，jobs consumer 与 producer 指向各自环境；生产两个 Worker 的日志开启且采样率为 1。
- app 可以幂等写入死信表，死信记录包含原 ID、原队列、尝试次数、原因、时间，运营渠道收到测试告警。
- production environment 允许 main 手动入口与 v* tag，保留审批；Sentry DSN 两端绑定、GitHub 上传配置及真实事件均已验收。
- 新迁移已由协调者生成、审阅 squawk 结果并判断 rollback-safe；两环境迁移入口的锁超时验证通过。
- **把仓库变量 `RELEASE_PHASE` 改为 `live`**，回读确认；普通手动发布不能绕过 CI，hotfix 必须有原因且摘要保留触发人。

## 8. 生产写操作清单


按 deploy-cloudflare 技能「写入前确认动作清单」，以下操作会在 Cloudflare 账号或生产库产生真实资源 / 权限变更，批准后由协调者执行并回读核对。下表列出需新建的生产资源与说明。

**A. 生产库备份权限**——以 `neondb_owner` 执行一次：

```sql
GRANT pg_read_all_data TO readonly;
```

原因：`readonly` 只在 public 有权限，`pg_dump` 读 `drizzle.__drizzle_migrations` 时报 `permission denied for schema drizzle`。`pg_read_all_data`（PG14+ 内置）可读全部 schema 与序列，仍不能写；权限与恢复演练说明（见 [restore §6](./restore.md)）。

**B. Cloudflare 资源**——先核对当前登录身份与写权限：

| 资源 | production（新建） | 说明 |
|---|---|---|
| Hyperdrive | `xuanxue-hyperdrive-production` / `xuanxue-hyperdrive-cached-production`（以 `deploy:resources` 计划输出为准） | 指向 `xuanxue_production` 的 app 非 pooled 直连，`sslmode=require`；缓存版沿用默认 max_age |
| KV `CACHE` | 新 KV namespace `xuanxue-cache-production`（同上，由 `deploy:resources --apply --allow-production` 创建） | web 与 jobs 共用 |
| R2 `FILES` | `xuanxue-files-production` + CORS（origin 为本项目生产 `APP_URL`，PUT/GET/HEAD，同 `scripts/deploy/files-cors.json`） | 用户文件；与备份桶 `xuanxue-production-backups` 分开 |
| R2 `RELEASE_ASSETS` | `xuanxue-release-assets-production` + 120 天清理规则 | 近几版构建文件，单独一个桶；命令见 [发版文件桶](production-xuanxue.md#发版文件桶) |
| Queues | `xuanxue-email-production` / `xuanxue-events-production` | 消费者参数同 `wrangler.jsonc` 顶层 |
| Workflow | `xuanxue-ai-media-production`（随 jobs 部署创建） | web 经 `script_name: xuanxue-jobs-production` 调用 |
| 限流 namespace | 为本项目环境分配三个独立整数 | 与其他环境、本地不共享计数 |
| Worker | `xuanxue-web-production` / `xuanxue-jobs-production`（首次发布创建） | web 绑定自定义域名为本项目生产域名 |

vars：`SENTRY_ENVIRONMENT=production`、`APP_URL`（本项目生产 HTTPS URL），按已确认的支付模式配置 `PAYMENT_MODE`（未接入 live 前关闭生产支付），jobs 的 `CRON_PROFILE` 按本项目调度需求选择。资源创建后把 ID 写入两个 `wrangler.jsonc` 的 `env.production`，以 `wrangler deploy --dry-run --env production` 与绑定名一致性检查验证。

**C. 生产 Worker secrets**——名称同 `PROJECT_SETUP.md`「Worker Secrets」清单（支付类除外），值需用户提供或新生成（如 `BETTER_AUTH_SECRET` 新随机值，OAuth / Turnstile 需为本项目生产域名新建生产应用）。

## 9. 生产 Worker secrets

按功能开关与实际两端消费者建立清单，写入前核对目标 Worker/environment。值由用户提供或安全生成，真值经交互或 stdin 写入；仅用 `wrangler secret list --env production` 核对名称。

| Worker | secrets 与来源 |
|---|---|
| `xuanxue-web-production` | 独立随机 `BETTER_AUTH_SECRET`；所选 OAuth 的生产 client ID/secret；本项目 Turnstile secret；可选 `BOOTSTRAP_ADMIN_EMAILS` |
| web / jobs 按消费者配置 | 文件桶的 `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`；AI Gateway token 或直连 Provider key；媒体 `FAL_KEY` / `MEDIA_WEBHOOK_SECRET`（两端共享值）；可选 `SENTRY_DSN` |
| `xuanxue-jobs-production` | `EMAIL_TRANSPORT`；resend 通道另需按站点的 `RESEND_API_KEY_EAST` / `RESEND_API_KEY_WEST`（各限本站发件域），cloudflare 通道不需要密钥、两站发件域先开通 Cloudflare 发信（[基础设施 §4](../07-infrastructure.md)）；支付与媒体功能所需 secrets |

OAuth 回调使用 §1a 的生产域名。文件与备份 R2 token 分开；同一绑定名只声明为 secret 或 var 之一。支付 secrets 仅在确认 live 账户、webhook 与生产支付清单后配置，详见 [支付联通](p2-payment-integration.md)。邮件 DNS 与服务商 Verified 状态需独立核验（cloudflare 通道用 `wrangler email sending list <域名>` 查）。

```sh
pnpm --dir apps/web exec wrangler secret put <SECRET_NAME> --env production
pnpm --dir apps/jobs exec wrangler secret put <SECRET_NAME> --env production
pnpm --dir apps/web exec wrangler secret list --env production
pnpm --dir apps/jobs exec wrangler secret list --env production
```

首次发布前完成 secret 名称、构建与绑定检查；值的有效性通过健康、注册邮件、OAuth 登录与所启功能验证。
