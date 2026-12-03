# Tasks

> 一个合并请求完成 1–6；7 为上线。负责人：主控（Claude）。

## 1. 接入模板实现

- [x] 1.1 `features/seo/origin.functions.ts` 改为 `getAnalyticsSites`，同步改三处测试 mock
- [x] 1.2 `routes/__root.tsx` loader 与 head 传 `pvuv`，删过时注释
- [x] 1.3 `features/analytics/head.ts` 追加 `pvuv` 参数与 `pvuvHeadScript`
- [x] 1.4 `features/analytics/track.ts` 加 `startPvuv`；`trackEvent` 与 `trackProductEvent` 改调模板 `sendPvuvEvent`
- [x] 1.5 `features/analytics/analytics.tsx` 按已匹配路由在 layout effect 启动
- [x] 1.6 `security-headers.ts` / `server.ts` 按配置放行 pvuv

## 2. 删除自有实现

- [x] 2.1 删除 `features/site/pvuv*.ts` 10 个文件，`git grep "site/pvuv"` 为空，全仓查 `xuanxue-pvuv` 与旧说法无残留

## 3. 配置

- [x] 3.1 `wrangler.jsonc` production `PVUV_SITES`；`template.config.ts` `analytics.pvuvSites`

## 4. 测试与检查

- [x] 4.1 恢复并适配 `analytics/pvuv.test.ts`（两站、`www.`、未登记域名、DNT / GPC、产品事件排队、项目敏感地址）
- [x] 4.2 `security-headers.test.ts`、`root-loader.test.ts`、`head.test.ts`
- [x] 4.3 `production.test.mjs`、`staging.test.mjs` 断言生产映射与 staging 为空
- [x] 4.4 `scripts/check-pvuv-single-loader.mjs` 进 `pnpm check`，附自测
- [x] 4.5 e2e：`pvuv-privacy.ts` 改认 `#xuanxue-pvuv-script`，加 f.js 计数、`data-site`、DNT / GPC、敏感页跳公开页场景
- [x] 4.6 `playwright.config.ts` 忽略 `pvuv-privacy.spec.ts`；`playwright.pvuv.config.ts` 配两站并跑两份 spec；`nightly.yml` 加 job

## 5. 文档与隐私政策

- [x] 5.1 `docs/runbooks/pvuv-fjs.md`、`docs/analytics.md`
- [x] 5.2 七份 `privacy.mdx`（主人定稿；更新日期上线当天填）

## 6. 验收（本地）

- [x] 6.1 `pnpm check`、`typecheck`、`check:deps`、`check:singletons`、`test`、`build` 全绿
- [x] 6.2 生产构建预渲染首页含一个 `#xuanxue-pvuv`，staging 构建不含（本机按生产配置构建复现不出生产变量，改以线上核对：2026-12-03 v0.1.48 两站首页 head 各一个配置、生产流水线 `check-site-isolation` 通过；staging 首页无配置）
- [x] 6.3 手动跑 `playwright.pvuv.config.ts` 全过，结果写进合并请求（含两站完整浏览流程、邮箱验证与注册页落地、上报 site 与地址规则核对；#327 最终 34/34 通过）
- [x] 6.4 main 对比本分支 f.js 插入时机（各 5 次中位数）写进合并请求
- [x] 6.5 首页预算按 D7：合并时的最终构建实测 352,899 B，保持 353,500 B，更新注释

## 7. 上线

- [x] 7.1 main CI 与 staging 部署成功；staging 首页无 pvuv 配置、CSP 无 pvuv（2026-12-03 cd8f4bd5）
- [x] 7.2 生产发布：流水线两站 `check-site-isolation` 与生产只读 e2e 通过（v0.1.48，2026-12-03 14:42 北京时间）
- [x] 7.3 生产只读核对两站：最多一份 f.js、`data-site` 正确、敏感页不加载、上报地址已脱敏（上线后两站各 15/15，含 DNT / GPC）
- [x] 7.4 通知增长官上线时间与口径变化（说明原文随上线汇报交协调者转达）

## 后续事项（不在本 change 内，第 2 轮审查记录的既有问题；归档时未做，另起任务）

- [ ] 8.1 （未做）`playwright.smoke.config.ts` 拒绝 `PRODUCTION_URL`（现在设了会进入只读生产项目），保留需要的本地只读覆盖后收紧匹配，删掉 `scripts/check-playwright-local.mjs` 中冒烟配置的欠账
- [ ] 8.2 （未做）本机 pvuv 套件关闭 Vite 热更新：本地代理只拦 HTTPS，热更新的 WebSocket 会尝试连正式域名
