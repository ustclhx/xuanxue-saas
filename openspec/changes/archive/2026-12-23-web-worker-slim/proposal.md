# web Worker 瘦身

## Why

web Worker 上传包 gzip 已到 8400 KiB（2026-12-22 本机实测 8399.7，CI 上 8437），项目预算 8500 只剩约 60–100 KiB，再加一个内容集合或一种语言就会挡住合并；模板默认预算是 5400。包里六成以上是「每次请求都不一定用到」的东西：构建期生成的内容正文（塔罗牌义等）、分享图片渲染引擎和六种语言的全部服务端文案。把它们移出包，页面和功能不变，预算可以回到模板默认值，后续内容增长也不再受包体积限制。

## What Changes

- **内容正文按需读取**：content-collections 生成物在服务端构建里拆成「索引」（slug、语言、标题、更新日期、内链等，留在包里）和「正文」（html、sections、faq 等，每条一个 JSON 文件，随同一版本作为 Workers 静态资源发布到内部路径）。服务端用到正文时经 `ASSETS` 绑定读取，同一隔离区内存缓存；内部路径对外一律 404。预渲染页面、站点地图与内链输出不变。
- **分享图片渲染移到单独的 Worker**：新增 `xuanxue-share-renderer` Worker，只装 satori / resvg 渲染引擎与分享卡字体；web 仍负责令牌解析、版式、主题、缓存与限流，渲染时把已展开的版式树经 service binding 交给新 Worker，拿回 PNG。分享卡地址、`v=` 版本串、R2 与边缘缓存、旧分享链接全部不变。
- **服务端文案按请求语言读取（未做，2026-12-23 决定，理由见 design.md 决策 3）**：原计划服务端构建保留基础语言 en 的文案函数，其余五种语言（及后台的 zh）的文案改为按语言的 JSON 字典，随同一版本作为内部静态资源发布；每个请求在渲染前按本次语言读取一次字典（隔离区内缓存）。东方站请求只会读东方站的语言，西方站只读 en / es。语言切换、hreflang、回退规则不变。
- **预算逐步下调**：每一步上线后把 `scripts/worker-budget.json` 的 web 预算降到实测值加少量余量；第 1、2 步完成后为 4900，低于模板默认 5400，欠账说明已删除。新 Worker 进入同一预算检查。
- 解锁邮件六语文案随第一步一起外置；客户端按语言拆分扩到全部非默认语言原为第三步的可选任务，随第三步一起不做。
- 紫微（iztro）与农历库（lunar-typescript / tyme4ts）本次不做，原因与估算见 design.md。

## Capabilities

### New Capabilities

- `web-worker-footprint`：web Worker 上传包的组成与预算——哪些数据不得打进包、移出后如何按需读取、读取失败时公开页面如何表现、预算如何随实测下调。

### Modified Capabilities

- `share-cards`：「分享卡片渲染」改为由独立渲染 Worker 执行并规定其不可用时的表现；「分享卡片防滥用」中渲染器的加载约束从「只在分享卡片路由中加载」改为「不进入 web Worker 包」，并发上限移到渲染 Worker。
- `production-deployment`：发布顺序加入渲染 Worker（在 web 之前部署），线上版本核对覆盖它。
- `staging-deployment`：staging 发布顺序同样加入渲染 Worker。

## Impact

- 代码：`apps/web/content-collections.ts` 下游的服务端读取点（约 25 个 `*.functions.ts` / `seo-pages.ts` / `pages.server.ts`）、`apps/web/scripts/`（新的内容拆分 Vite 插件）、`apps/web/src/server.ts` 与 `server/cloudflare/share-card-renderer.ts`（渲染能力改为 service binding）、`server/project-gate.ts`（内部路径 404）。
- 新应用：`apps/share-renderer`（Worker、wrangler.jsonc、构建与测试），进入 pnpm workspace、turbo、`scripts/check-worker-budget.mjs`、`scripts/check-wrangler-envs.mjs`。
- 发布：`.github/workflows/deploy-production.yml`、`deploy-staging.yml`、`scripts/deploy/verify-activation.mjs`、`scripts/production/*.test.mjs`；生产与 staging 各多一个 Worker（无新密钥、无新数据库连接、无新付费资源）。
- 文档：`docs/share-cards.md`、`docs/02-project-structure.md`、`docs/ci.md §3`、`docs/runbooks/production-xuanxue.md`、`docs/upgrades/` 中对 0.25.0 欠账的说明。
- 与模板的差异：分享渲染 Worker 与内容拆分插件是项目自有；`server.ts`、`deploy-*.yml` 已是项目改动过的模板文件，差异在提交说明中登记，模板同步时保留。
- 不影响：数据库、Neon 缩容到零（新读取路径不查库）、第三方登记（不新增第三方服务或 SDK，渲染库只是换到新 Worker）、页面视觉与文案。
