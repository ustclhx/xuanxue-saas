# Cloudflare 形态生产数据库恢复与演练

对应 `add-cloud-production-neon` 4.1 / 4.2 与 production-deployment spec「生产数据库备份与恢复演练」。生产库为 Neon 项目 `xuanxue-production`（`<project-id>`，默认分支 `main`），项目与凭据见 [production-neon](./production-neon.md)。

**铁律**：演练与恢复只创建临时目标（Neon 临时分支或本地临时库），**不覆盖、不重置生产 `main` 分支**；校验只读执行；不在命令参数、日志或证据中写连接串与密钥。

## 1. 现在能用的恢复来源（2026-12-06 核对）

| 来源 | 现状 | 能恢复到 | 用法 |
|---|---|---|---|
| A. Neon 时间点分支 | 生产项目历史保留 **24 小时**（`history_retention_seconds = 86400`，Launch 档默认值；使用者 2026-12-06 决定不调长） | 最近 24 小时内任意时间点 | 下方 §2 |
| B. 每日逻辑备份 | **没有在跑**：`backup-production.yml` 工作流在仓库里，但 `production-backup` environment、其中的 secrets、R2 桶 `xuanxue-production-backups` 与仓库变量 `PRODUCTION_BACKUP_SCHEDULE` 都没有建（使用者 2026-12-06 决定暂不补），定时运行全部跳过，R2 里没有任何备份 | — | 补齐后按 §3 |
| C. 手动保留的分支 | Neon 分支 `backup-pre-v0.1.9-20261030`：2026-10-30 发布 v0.1.9 前从 `main` 留下的完整副本，没有计算端点，不会自动过期 | 2026-10-30 发布前那一刻 | 下方 §2.1 |

超过 24 小时的回溯只能回到 C 那一刻；Neon 项目或账号不可用时目前没有站外副本。

## 2. 路径 A：Neon 时间点分支

```sh
# 目标时间用 UTC ISO 格式；分支 24 小时后自动过期，演练结束仍应主动删除
neonctl branches create --project-id <project-id> \
  --name restore-drill-<YYYYMMDD> --parent <2026-10-20T03:00:00Z> \
  --expires-at <创建时间 + 24h> --no-secrets --output json
```

取临时分支的 readonly 非 pooled 连接串（`neonctl connection-string restore-drill-<YYYYMMDD> --project-id <project-id> --database-name xuanxue_production --role-name readonly`），只放进环境变量，运行校验：

```sh
RESTORE_DATABASE_URL=<只在环境变量中> SOURCE_DATABASE_URL=<生产 readonly，只在环境变量中> \
  node scripts/production/verify-restore.mjs --roles
```

`--roles` 额外核对三角色仍受限（时间点分支保留集群角色）。演练结束：`neonctl branches delete restore-drill-<YYYYMMDD> --project-id <project-id>`。

### 2.1 从手动保留的分支恢复（路径 C）

`backup-pre-v0.1.9-20261030` 本身没有计算端点，不直接连它。以它为父分支建一个临时分支再连：

```sh
neonctl branches create --project-id <project-id> \
  --name restore-from-20261030-<YYYYMMDD> --parent backup-pre-v0.1.9-20261030 \
  --expires-at <创建时间 + 24h> --no-secrets --output json
```

之后取连接串、运行 `verify-restore.mjs`、演练结束删除临时分支，都与上面相同（把分支名换成新建的临时分支）。不要删除或改动 `backup-pre-v0.1.9-20261030` 本身。

真正需要用历史数据恢复生产时，先停写（暂停 jobs 发布或开启维护）、评估差异，再由用户决定：把应用切到恢复分支，或从恢复分支导出少量数据回写。不要直接 reset `main`。

## 3. 路径 B：逻辑备份恢复

> 现在没有逻辑备份可用（见 §1）。以下为补齐 `production-backup` 环境、R2 桶与定时开关之后的做法。

前提：age 私钥（开发机 `~/.config/xuanxue/production-backup.agekey` 或离线副本）、R2 读取凭据。

1. 列出并下载目标备份（对象键 `neon/xuanxue_production/YYYY/MM/DD/xuanxue_production-<UTC>.dump.age`），核对对象元数据 `sha256` 与本地 `shasum -a 256` 一致。
2. 恢复到临时目标：与生产同大版本或更新的本地临时 PG 容器（生产大版本以 `SHOW server_version_num` 为准；本地开发用的 `xuanxue-pg` 是 PG 17，生产更新时不能直接用），或新建一个空的 Neon 临时分支 / 数据库。不要恢复到 `xuanxue_dev` 或生产 `main`。

   ```sh
   docker exec xuanxue-pg psql -U postgres -qAt -c "CREATE DATABASE restore_drill"
   age -d -i ~/.config/xuanxue/production-backup.agekey <下载的文件>.dump.age \
     | docker exec -i xuanxue-pg pg_restore -U postgres -d restore_drill \
         --no-owner --no-privileges --exit-on-error
   ```

   备份以 `--no-owner --no-privileges` 生成；恢复到需要对外服务的目标时，再以 migrator 执行 `infra/local/initdb/02-db-grants.sql` 设置 owner 与权限。
3. 校验（逻辑恢复的新库没有原角色，不加 `--roles`）：

   ```sh
   RESTORE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/restore_drill \
     SOURCE_DATABASE_URL=<生产 readonly，只在环境变量中> \
     PSQL=/opt/homebrew/opt/libpq/bin/psql node scripts/production/verify-restore.mjs
   ```

4. 清理：`DROP DATABASE restore_drill`，删除下载的加密文件。

## 4. 校验内容

`scripts/production/verify-restore.mjs` 在只读事务中逐项输出 `{"check","ok"}`，任一失败退出码为 1：

- `source_version`、`server_version`：从生产只读读取实际大版本，恢复目标不得低于它（不写死版本号）。
- `migrations`：`drizzle.__drizzle_migrations` 行数等于 `packages/db/migrations/meta/_journal.json` 条目数。
- `business_tables`、`constraints`：public 表存在，所有约束已验证。
- `credits_balance`：每个空间 ledger 合计 = active 剩余 + held − debt（与 `reconcileWorkspaceCredits` 相同）。
- `--roles` 时另查 `roles`、`role_permissions`。

另输出 `user`、`organization`、`payment`、`credit_ledger`、`ai_task` 行数，与恢复目标时间点的生产只读查询对比。

## 5. 演练记录

上线前及之后每季度各演练一次两条路径，证据写入 `EVIDENCE_DIR/production/restore-<YYYY-MM-DD>.md`（未设置时使用 `test-results/evidence/`，归档到私有证据库）：目标时间点、备份对象键与 sha256、开始 / 可查询 / 校验完成的 UTC 时间、RTO（开始到校验通过）、RPO（目标时间与实际数据最新时间之差）、各项校验结果与行数对比、临时资源已删除。演练时同时验证 age 私钥离线副本可解密。
