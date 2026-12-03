# Design

完整的现状核查、两份方案对照与给增长官的说明见合成方案（仓库外 `~/.claude/codex-specs/xuanxue-saas/pvuv-migration/synthesis.md`）。这里只记决定。

## D1 原子替换

删旧、接新、写配置在同一个合并请求、同一次部署。不存在两套都在线上的版本。即使有访客持旧 HTML，自有实现与模板配置标签 id 同为 `xuanxue-pvuv`，混合时两边都判定「已存在」而不加载，只会少计、不会双加载。

## D2 配置来源

site id 以 2026-12-03 生产页面上 f.js 的 `data-site` 为准（西方站 `9WXDSwET`、东方站 `jphDLWjj`），手写进 `env.production.vars.PVUV_SITES`；不写 `PVUV_SITE`，未登记域名（`*.workers.dev`、预览）不统计。`template.config.ts` 的 `analytics.pvuvSites` 写同一映射：Cloudflare 运行时不读它，但 `growth:provision` 会同时核对两处。staging 不配置，保持不统计。

生产预渲染取 wrangler production vars，与已在线上生效的 `#xuanxue-plausible` 同一机制，所以预渲染页带上 pvuv 配置；部署后 `check-site-isolation` 两站核对。

## D3 启动时机

采用模板写法：`ProductAnalytics` 按 `matches.at(-1).pathname` 在 `useLayoutEffect` 调 `startPvuv`，先于页面组件 effect（产品事件可以排队），且从敏感页客户端跳到公开页时当次导航即插入。以 main 对比本分支「导航开始 → f.js 请求」中位数为准，晚超过 500 ms 才在本 change 内调早。

## D4 证明只有一份 f.js

- 源码期：`scripts/check-pvuv-single-loader.mjs` 进 `pnpm check`，`features/site/pvuv*` 不得存在；`pvuv.ai/f.js` 字面量只允许出现在 `packages/config` 常量、测试与检查脚本；`createElement('script')` 并引用 pvuv 地址的只允许 `features/analytics/pvuv-loader.ts`。
- 运行期：本机 `playwright.pvuv.config.ts` 与生产只读 e2e 拦截计数 f.js 请求与 `script[src*="pvuv.ai/f.js"]`。
- 部署期：`check-site-isolation` 对两站核对 head 里 pvuv 配置与期望 site 一致。

## D5 e2e 组织

`e2e/pvuv-privacy.spec.ts` 需要配置了 pvuv 的 dev 服务器，从默认配置移到 `playwright.pvuv.config.ts`（与模板 `pvuv.spec.ts` 一起，只匹配 `e2e/` 顶层这两份），默认配置加 `testIgnore`。生产只读用例不设 `PRODUCTION_URL` 时跳过；`scripts/check-playwright-local.mjs` 用 `--list` 核对本地配置不会列出 `e2e/production/` 与 `e2e/staging/` 下的用例。该配置下载真实 f.js，不进合并检查，进夜间检查；本 change 验收手动跑一次。生产只读 `e2e/production/pvuv-privacy.spec.ts` 不变，随生产部署跑。

## D6 隐私政策

模板遵守 DNT / GPC，七份 `privacy.mdx` 中「无论是否发送 DNT / GPC 都会设置 pvuv Cookie」改为「发送时不加载 pvuv」。对外文字由主人定稿，代码不等文字。

## D7 预算

首页脚本预算不得高于替换前的 353,500 B。替换后合并时的最终构建实测 352,899 B（替换前 352,731 B，+168 B；预算余量 601 B）；按「实测 × 1.003 向上取整到百位」是 354,000 B，会放宽，所以保持 353,500 B，不专门为此减包。以后有确实多余的代码能减，就按减后的 CI 实测向上取整到百位收紧。

## D8 上报地址的参数白名单

上报地址的查询参数只允许 `utm_source`、`utm_medium`、`utm_campaign`、`utm_term`、`utm_content`，以及一个批准的固定例外 `__pvhp=1`：f.js 用它识别爬虫，值固定、不含个人信息，旧实现同样保留。代码（`pvuv-rewrite.ts` 的 `PVUV_KEPT_QUERY_PARAMS`）、浏览器用例的核对规则（`e2e/pvuv-privacy.ts`）与本节是同一条规则；地址一律不带片段。

## 回滚

只停 pvuv：清空 production `PVUV_SITES` 重新部署。整版回滚：按上一个 tag 重新部署 `deploy-production.yml`。无数据迁移。
