# Proposal

## Why

两站的 pvuv.ai 页面统计现在由项目自有实现（`apps/web/src/features/site/pvuv*.ts`）在客户端插入 f.js，site id 写死在代码里。模板 0.12.0 已把同一套防泄露代码收进 `features/analytics/`，改为按 `PVUV_SITES` 配置驱动、服务端输出配置、遵守 DNT / GPC，并已随同步进入本仓库但未启用。两套并存会让后续同步一直绕开 pvuv，并且自有实现客户端插入的脚本发布门禁数不到。本 change 改用模板实现、删除自有实现（模板 add-growth-autoprovision 任务 7.2）。

## What Changes

- 接上模板 pvuv：根 loader 改用 `getAnalyticsSites`，head 输出 `#xuanxue-pvuv` 配置，`ProductAnalytics` 在 layout effect 启动，`trackEvent` 与项目的 `trackProductEvent` 都转发给模板的 `sendPvuvEvent`，CSP 只在配置时放行 pvuv。
- 删除 `features/site/pvuv*.ts`（5 个源码、5 个测试）与全部调用点，同一个合并请求、同一次部署。
- 生产 `PVUV_SITES = arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj`（沿用线上 site id），`template.config.ts` 的 `analytics.pvuvSites` 写同一映射；staging 不配置。
- **BREAKING（统计口径）**：发送 DNT 或 GPC 的访客不再加载 f.js、不再计入 pvuv；七份隐私政策同步改写对应句子。
- 新增源码检查：pvuv 只能经 `features/analytics` 加载；e2e 计数每个页面最多一份 f.js。本机 pvuv e2e 挪到 `playwright.pvuv.config.ts`，进夜间检查。
- 首页脚本预算按替换后实测 × 1.05 收紧。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `product-analytics`：新增「pvuv 页面统计」要求（两站按域名选 site、敏感页与 DNT / GPC 不加载、每页最多一份脚本、上报地址脱敏）。

## Impact

- 代码：`apps/web/src/features/analytics/*`、`features/seo/origin.functions.ts`、`routes/__root.tsx`、`security-headers.ts`、`server.ts`；删除 `features/site/pvuv*`。
- 配置：`apps/web/wrangler.jsonc` production vars、`template.config.ts`。
- 测试与检查：单测、`scripts/production/production.test.mjs`、`scripts/staging/staging.test.mjs`、e2e 与 Playwright 配置、`nightly.yml`、新检查脚本。
- 文档与内容：`docs/runbooks/pvuv-fjs.md`、`docs/analytics.md`、七份 `privacy.mdx`。
- 不影响支付、登录、权限、数据库。
