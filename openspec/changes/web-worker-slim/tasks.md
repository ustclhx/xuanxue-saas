# web Worker 瘦身任务

三个子任务（第 2–4 组）各自一个合并请求、各自发版、各自可回滚；第 2、3 组改动文件不重叠，可并行开发，按 2→3→4 顺序合并。每组合并前跑 `pnpm check`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:worker-budget --report`，并用打「可以合并」标签的完整 CI（含 e2e-smoke 与 Worker 预算）。

## 1. 体积报告与比对工具（随第 2 组的合并请求一起提交）

- [ ] 1.1 `scripts/check-worker-budget.mjs --report` 增加「按来源 gzip 估算」：按 source map 把每个上传模块的生成代码切片归到来源（npm 包、内容集合、paraglide 文案、`src/features/<目录>`），分组单独 gzip 后列前 20，并注明分组合计不等于整体；`scripts/check-worker-budget.test.mjs` 用小夹具断言分组与排序；验证：本地 `--report` 输出与 design.md 实测表同量级。
- [ ] 1.2 新增 `scripts/compare-prerender.mjs <旧 dist/client> <新 dist/client>`：逐字比对全部预渲染 HTML、站点地图与 robots（忽略 `__BUILD_DATE__` 等登记的可变字段），有差异时列出文件并以非零退出；附单元测试；验证：对同一提交的两次构建运行输出零差异。

## 2. 内容正文按需读取（预计省 1.9–2.2 MiB）

- [ ] 2.1 为每个内容集合登记索引字段白名单（项目文件 `apps/web/scripts/content-index-fields.ts`），白名单之外的字段视为正文；验证：单元测试断言每个集合的索引字段都存在于 schema，且 `html`、`sections`、`faq` 等长字段不在任何白名单里。
- [ ] 2.2 新增 ssr 专用 Vite 插件 `apps/web/scripts/content-split.ts`：把 `content-collections` 改写为只含索引字段的模块，并在 ssr 构建 `writeBundle` 时把每条正文写到 `dist/client/_data/content/<集合>/<locale>/<key>.json`；客户端环境不处理；验证：构建后正文文件数等于各集合条目数之和，服务端上传包中搜不到抽样的牌义 html 片段（写成守卫测试）。
- [ ] 2.3 新增 `apps/web/src/server/content-store.ts`：`loadContent(collection, entry)` 经 `env.ASSETS` 读同版本正文，隔离区内缓存（条数与字节双上限、同一条并发只读一次），读取失败抛 503 AppError（`no-store`）并记 `content.load_failed`；验证：单元测试覆盖命中缓存不再读取、并发去重、失败映射 503。
- [ ] 2.4 把 `isInternalSitePath` 扩展到 `/_data`，公开请求返回本站 404；验证：单元测试与 `e2e/seo.spec.ts` 增加一条直接请求正文 JSON 得到 404、响应不含正文。
- [ ] 2.5 按类型检查报出的读取点逐个改为 `await loadContent(...)`（约 25 个：`features/**/page.functions.ts`、`*.functions.ts`、`tarot/meaning.functions.ts`、`marketing/content.functions.ts`、`seo/pages.server.ts` 只用索引不改）；验证：`pnpm typecheck` 通过，现有单元测试（tarot meanings、zodiac、angel、compat、yearly、legal-pages、indexing、sitemap-lastmod 等）全部通过。
- [ ] 2.6 预渲染与线上行为核对：改动前后各构建一次跑 `compare-prerender.mjs`，零差异；本地 preview 逐一客户端导航到塔罗牌义（西方 en/es、东方英文感情）、东方生肖配对、生肖、年运、合婚、八字概念、西方星座、天使数字、个人年、月相、逆行、法律页，内容与改动前一致；`e2e/tarot-meanings.spec.ts`、`tarot.spec.ts`、`dual-site-seo.spec.ts`、`hydration.spec.ts`、smoke 全过；证据写入 `EVIDENCE_DIR`。
- [ ] 2.7 正文读取失败的降级：用测试夹具让 `ASSETS` 返回 500，验证客户端导航显示带导航的兜底错误界面且响应 `no-store`，直接打开预渲染地址仍返回完整页面（加入现有 e2e 或单元测试）。
- [ ] 2.8 文档：`docs/02-project-structure.md` 写明内容正文的位置与读取方式、`_data` 内部前缀；`apps/web/content-collections.ts` 顶部注释补「正文在服务端按需读取」；新增集合时要登记索引字段（由 2.1 的测试守着）。
- [ ] 2.9 按 CI 实测把 `scripts/worker-budget.json` 的 web 预算下调（实测向上取整到 50 再加 100，约 6350）并更新 `_说明`；验证：`check-worker-budget-debt` 通过，CI 的 Worker 预算步骤通过。
- [ ] 2.10 合并、发版，线上核对：两站各打开 3 个内容页的预渲染地址与客户端导航，`/api/health` 版本正确，`/_data/...` 返回 404；回执记录实测体积。

## 3. 分享卡渲染移到独立 Worker（预计省 1.2–1.26 MiB）

- [ ] 3.1 新建 `apps/share-renderer`（package.json、wrangler.jsonc 含顶层 / staging / production 三段，`workers_dev: false`、`preview_urls: false`、无路由、静态资源目录放分享卡字体，构建时从 `apps/web/public/fonts/share-card/` 复制），加入 pnpm workspace 与 turbo；把 cf-workers-og 依赖从 apps/web 移到这里；验证：`pnpm --filter @xuanxue/share-renderer build` 成功，`scripts/check-deps.mjs` 与 `check-wrangler-envs.mjs` 通过（必要时为新 Worker 补规则与测试）。
- [ ] 3.2 渲染 Worker 实现 `WorkerEntrypoint` 的 `render({ version, element, fonts })`：只接受已知 version，复用现有渲染核心（字体组装、并发上限、超时，`features/share-cards/renderer.ts` 移到可共享位置或由新应用引用），忙时返回可识别的 busy 错误；验证：单元测试覆盖中文、韩文（项目字体）、超长标题截断、未知版本报错、并发超限。
- [ ] 3.3 web 侧：版式元素展开为只含原生标签的普通对象树（复用 `collectText` 的遍历），字体计划随请求发送；`runtime.shareCardRenderer` 改为经 service binding（`SHARE_RENDERER`）调用并设超时，busy / 失败映射为现有 503 + `Retry-After` + `no-store`；绑定缺失时能力不可用，只影响卡片路由；删除 web 里的 `server/cloudflare/share-card-renderer.ts` 与 Inter 字体导入；验证：`image.test.tsx`、`render` 相关测试改用假渲染端通过，新增「展开后的对象树与原元素渲染结果一致」测试。
- [ ] 3.4 web 的 wrangler.jsonc 三段各加 `services` 绑定（staging / production 指向对应环境名），`env.ts` 校验把它当作分享卡专用绑定；本地开发与 e2e 用 Vite 插件 `auxiliaryWorkers` 同时运行渲染 Worker；验证：`pnpm dev` 下 `e2e/share-card.spec.ts`、`share-cards.spec.ts`、`share-page.test.tsx` 不改用例全部通过。
- [ ] 3.5 体积守卫：`scripts/check-worker-budget.mjs` 的 WORKERS 加入 share-renderer，`worker-budget.json` 加预算行（实测 + 100），`check-worker-budget-debt.mjs` 的 `INTRO_CAPS_KIB` 加入它；web 上传包不得含 resvg / satori / 分享卡字体模块（守卫测试，对应 share-cards「web 包不含渲染引擎」）；验证：三项测试通过。
- [ ] 3.6 发布流水线：`deploy-staging.yml` 与 `deploy-production.yml` 在 jobs 之后、web 之前构建并部署渲染 Worker（资源解析只查找，生产不创建），部署记录写 `WRANGLER_OUTPUT_FILE_PATH`；`scripts/deploy/verify-activation.mjs` 同时核对它的当前部署只有本次版本且占 100%；`scripts/production/*.test.mjs` 与 `workflows.test.mjs` 按新顺序断言；验证：相关脚本测试通过。
- [ ] 3.7 staging 冒烟增加一张固定测试分享卡请求（返回 200、1200×630 PNG），生产冒烟保持只读、只请求已缓存的样例卡或跳过；验证：staging 部署流水线全绿。
- [ ] 3.8 文档：`docs/share-cards.md`（渲染位置、绑定、失败表现、本地开发）、`docs/02-project-structure.md`（新应用与依赖方向）、`docs/runbooks/production-xuanxue.md`（多一个 Worker 的发布与回滚）；官方文档链接旁注明核对日期（service binding 计费、satori 普通对象输入、Vite `auxiliaryWorkers`）。
- [ ] 3.9 按 CI 实测下调 web 预算（约 5150）；合并后先确认 staging 部署成功（含新冒烟），再发生产；线上核对：两站各打开一条分享页，已存卡片与新渲染卡片都返回 PNG，旧分享链接（迁移前创建的）仍可用；回执记录实测体积。

## 4. 服务端文案按请求语言读取（预计省 300–360 KiB）

- [ ] 4.1 扩展 `apps/web/scripts/locale-split.ts` 加 ssr 模式：服务端每条文案模块只保留 en 函数，其他语言改为 `serverMessage(locale, 序号, inputs)` 查字典；构建时把各语言原始模式串写到 `dist/client/_data/messages/<locale>.json`（后台 `_data/admin-messages/<locale>.json`），并校验全部文案只含纯字符串与 `{参数}`，否则构建失败；验证：插件单元测试覆盖改写、别名（与 en 相同的文案）、变体拒绝。
- [ ] 4.2 新增 `features/i18n/server-messages.ts`：`ensureMessages(locale)` 经 `env.ASSETS` 读字典并在隔离区缓存，`serverMessage` 在字典未加载时抛错并记日志；`request.server.ts` 在确定语言后渲染前加载本次语言，后台路由加载后台字典；验证：全量比对测试——每种语言每条文案「原 Paraglide 函数输出 == 字典插值输出」（用夹具参数），未加载即调用的测试失败。
- [ ] 4.3 搜出全部服务端显式指定语言的文案调用（认证邮件、按收件人语言的通知、预渲染内部请求等），调用前加载对应字典；验证：`e2e/auth.spec.ts` 中各语言验证邮件、`locale-ja.spec.ts`、`locale-es.spec.ts`、`admin-locale.spec.ts` 通过。
- [ ] 4.4 字典读取失败的降级：夹具让字典读取失败，动态页面返回 5xx + `no-store`，预渲染页照常返回，不出现英文或键名；验证：新增测试通过。
- [ ] 4.5 行为核对：`compare-prerender.mjs` 零差异；`hydration.spec.ts`、`site-locale.spec.ts`、`locale-continuity.spec.ts`、`dual-site-seo.spec.ts`、`app-locale-fallback.spec.ts`、smoke 全过；本地两站各语言打开一个需服务端渲染的页面（每日运势、登录后工作台、后台），文字与改动前一致；证据写入 `EVIDENCE_DIR`。
- [ ] 4.6 文档：`docs/02-project-structure.md` 与 i18n 相关说明写明服务端只内置 en、其余语言按请求读取；`locale-split.ts` 顶部注释更新。
- [ ] 4.7 按 CI 实测下调 web 预算到不高于 5400（实测加余量，预计约 4900），删除 `_说明` 中的欠账描述，`docs/ci.md §3` 与 `docs/upgrades/0.25.0.md` 去掉「本项目 8500」例外，`check-worker-budget-debt.mjs` 的 web 引入上限改为 5400；验证：预算检查与欠账检查通过。
- [ ] 4.8 合并、发版，线上核对：东方站五种语言、西方站两种语言各打开一个服务端渲染页面与一次客户端导航，文字正确、无水合错误（按 pageerror + console 监听 ≥10 秒）；`/api/health` 版本正确；回执记录最终体积。

## 5. 收尾核对

- [ ] 5.1 三步全部上线后，在主分支跑一次 `pnpm check:worker-budget --report`，把最终体积、各步实际节省与 design.md 预计对照写进最后一个合并请求说明；若仍高于 5400，按 design 决策 5 另起紫微 / 农历库瘦身的 change，而不是调高预算。

## Workflow follow-up

- 全部任务合并并上线后由协调者同步 specs 并归档本 change。
- 是否把「内容正文按需读取、分享渲染独立 Worker、服务端文案按语言读取」作为改进建议报告给模板仓库，按项目约定先起草脱敏报告给使用者看，同意后再提交。
