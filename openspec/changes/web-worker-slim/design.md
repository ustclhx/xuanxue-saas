# web Worker 瘦身设计

## Context

### 实测（2026-12-22，主分支 cb69a3b23，本机构建）

方法：`pnpm build` 后跑 `pnpm check:worker-budget --report`，它用 `wrangler deploy --dry-run --outfile` 打出与上传完全相同的包（`test-results/worker-budget/web.bundle`），按 wrangler 同一算法得出总 gzip。逐模块与按来源的拆分用一次性脚本：解析同一份上传包，逐模块 gzip；再按 `apps/web/dist/server/**/*.js.map` 把每个模块的生成代码按映射切片归到来源（npm 包、`.content-collections/generated/<集合>`、`src/paraglide/messages`、`src/features/<目录>` 等），每组拼接后单独 gzip。分组单独压缩的合计（6804 KiB）低于整体，只用于看占比和估算节省，不与总数相加比较。实施第 1 步会把按来源的 gzip 估算并入 `--report`，以后不需要一次性脚本。

总数：web gzip **8399.7 KiB**（上限 8500，CI 上同一提交 8437），未压缩 34232 KiB，1036 个模块，本机启动 74.6 ms；jobs 822.4 / 950 KiB。

上传模块 gzip 前 20（KiB）：

| # | 模块 | gzip | 原始 | 主要内容 |
|---|---|---|---|---|
| 1 | assets/pages.server-*.js | 1265.5 | 4191.5 | 公开页面清单 + 被它静态引用的内容集合（配对、西方星座、年运等） |
| 2 | assets/resvg-*.wasm | 927.7 | 2420.5 | 分享卡 PNG 光栅化 |
| 3 | assets/allTarots-*.js | 855.2 | 3465.5 | 塔罗牌义集合（468 条，html 占 72%） |
| 4 | assets/src-CyDtbiR2.js | 334.0 | 1626.1 | 共享依赖块（zod、better-auth 等） |
| 5 | assets/share-card-renderer-*.js | 263.5 | 871.8 | satori、yoga、cf-workers-og 及其内置字体 |
| 6 | assets/src-B1-5fwcp.js | 241.1 | 1121.2 | 共享依赖块 |
| 7 | index.js | 239.4 | 1046.8 | 入口 |
| 8 | assets/ziwei-*.js | 181.9 | 751.8 | iztro、lunar-typescript、lunar-lite、i18next 与 iztro 多语言包 |
| 9 | assets/router-*.js | 144.8 | 590.6 | 路由表 |
| 10 | assets/src-DiuxVpX-.js | 133.2 | 747.5 | 共享依赖块 |
| 11 | assets/markdown-*.js | 130.6 | 608.7 | Markdown 渲染 |
| 12 | assets/catalog-*.js | 127.3 | 471.2 | 套餐与模型目录 |
| 13 | assets/dist-*.js | 124.5 | 578.5 | 依赖块 |
| 14 | assets/allTarotFeelings-*.js | 118.2 | 398.1 | 东方站英文塔罗感情集合 |
| 15 | assets/surface-context-*.js | 92.6 | 355.0 | 界面上下文 |
| 16 | assets/ui-*.js | 79.5 | 749.9 | packages/ui |
| 17 | assets/input-*.js | 79.1 | 280.7 | 表单输入 |
| 18 | assets/allCompats-*.js | 65.1 | 216.7 | 八字合婚集合 |
| 19 | assets/allConcepts-*.js | 57.7 | 163.7 | 八字概念集合 |
| 20 | assets/schemas-*.js | 57.2 | 268.9 | 数据库 schema |

按来源（分组单独 gzip，KiB）：内容集合合计 2393（allTarots 853、allZodiacPairs 517、allWesternZodiacs 173、allYearlies 129、allTarotFeelings 118、allAngelNumbers 96、allLegalPages 87、allNumerologies 87、allZodiacs 79、allCompats 65、allConcepts 57、其余 < 50）；resvg wasm 963；`src/paraglide/messages` 422；cf-workers-og 143；`src/paraglide-admin/messages` 50；lunar-typescript 103；tyme4ts 75。上次同步报告的估算基本成立，pages.server 块的大部分确实是被它引用的内容集合。

内容集合按字段（JSON 字符数）：正文类字段（html、sections、faq、lede、各类 note、focus 等）占 90% 以上，例如 allTarots 2040K 中 html 1465K、faq 299K；allZodiacPairs 1047K 中 sections 650K、faq 181K。索引类字段（slug、locale、title、description、updated、parent、related、`_meta`）合计约 5–8%。

### 结构事实

- 预渲染页面作为静态资源发布，由项目闸门按 Host 读出返回，不运行 SSR；Worker 包里的内容数据只在客户端导航调用的 server function、未预渲染的 SSR 页面、站点地图与内链计算中用到。
- `run_worker_first` 覆盖 `/*`（排除 `/assets/*`、字体、图片等），所以新增的内部数据路径默认先进 Worker，可以在 Worker 里一律 404；Worker 自己经 `env.ASSETS.fetch` 读取不受影响。`/_site` 已是同类内部前缀（`features/site/static-pages.ts` 的 `isInternalSitePath`）。
- Workers 静态资源随 Worker 版本一起上传、一起生效，回滚到旧版本时读到的也是旧版本的资源（[Static Assets](https://developers.cloudflare.com/workers/static-assets/)，实施时核对并在文档旁注明核对日期）。当前 `dist/client` 4635 个文件，新增约 1400 个，低于平台单版本文件数上限（[Limits](https://developers.cloudflare.com/workers/platform/limits/#static-assets)，实施时核对）。
- Worker 体积预算按「整个上传包」计算，动态 `import()` 拆出的块仍在包里，只改启动耗时不改体积。所以只有把数据移出包（静态资源或另一个 Worker）才会降预算数字。
- 分享卡渲染已经是 WebRuntime 注入的能力（`runtime.shareCardRenderer`，`server.ts` 里动态 import `server/cloudflare/share-card-renderer.ts`），换实现只动注入点与渲染器模块，路由、缓存、限流代码不变。
- 服务端 paraglide 采用 message-modules 输出，每条文案模块含六种语言的函数；客户端已有项目插件 `scripts/locale-split.ts` 把新语言拆成按需字典。基础语言是 en，两站根路径都是 en。文案全是带 `{参数}` 的纯字符串，没有复数或分支变体（`messages/**` 中无 `match`、`declarations`）。

## Goals / Non-Goals

**Goals:**

- web 上传包从 8400 KiB 降到 5400 KiB 以下，每步上线后把预算压到实测加少量余量。
- 页面、功能、地址、文案、预渲染输出、站点地图、hreflang、分享卡地址与缓存全部不变。
- 公开页可用性不新增对数据库、后台配置或外部服务的依赖；新读取路径不查库，Neon 仍可缩容到零。
- 每一步可单独上线、单独回滚。

**Non-Goals:**

- 不拆成东西两站各一个 web Worker（见决策 4）。
- 不做紫微与农历库瘦身（见决策 5），除非前三步实测后仍高于 5400。
- 不改客户端包与首页脚本预算；不改 jobs。
- 不改构建期静态分享图（`dist/client/og/`，Node 渲染）。

## Decisions

### 1. 内容正文放 Workers 静态资源，按条读取

服务端构建（只 ssr 环境）加项目插件 `content-split`：对 `content-collections` 的每个集合，按集合登记的索引字段白名单生成「索引模块」留在包里，其余字段按条写成 `dist/client/_data/content/<集合>/<locale>/<key>.json`。服务端用 `loadContent(collection, entry)` 读取正文：经 `env.ASSETS.fetch` 取同版本文件，隔离区内按条缓存（上限按条数与字节数双重限制，先进先出），并发同一条只发一次读取。

- 索引类型去掉正文字段，凡是同步读取正文的地方类型检查直接报错，逐个改成在 server function / loader 里 `await` 读取——改动点由类型检查列全，不靠人工搜。
- 预渲染时 preview 服务同样有 `ASSETS`（dist/client），插件在 ssr 构建 `writeBundle` 时写出正文文件，早于预渲染。
- `_data` 加入内部前缀（与 `/_site` 同一判断），公开请求一律返回本站 404。
- 读取失败：server function 抛 503 AppError（带 `no-store`），客户端走现有兜底错误界面；预渲染页不经过这条路径，不受影响。读取路径不查库。
- 首屏与 SEO：直接打开的公开页是预渲染 HTML，不变；客户端导航多一次同机房静态资源读取（隔离区缓存命中后为零），预计增加几毫秒。站点地图与内链只用索引字段，仍同步计算。
- 成本：经绑定读取静态资源不计费（[Pricing](https://developers.cloudflare.com/workers/platform/pricing/#static-assets)，实施时核对）；不新增数据库查询。
- 备选：R2——不随 Worker 版本原子生效，回滚会读到新数据，还要额外的上传与清理步骤和读请求费用；KV——同样不随版本、最终一致、写入要另起流程。都不选。
- 预计节省：内容集合 2393 KiB 中留下 5–8% 的索引，约省 **1.9–2.2 MiB**。

### 2. 分享卡渲染移到新的 `xuanxue-share-renderer` Worker

新应用 `apps/share-renderer`：一个只导出 `WorkerEntrypoint` 的 Worker，RPC 方法 `render({ version, element, fonts })` 返回 PNG 字节。它包含 cf-workers-og（satori + resvg wasm）、Inter 西文字体、并发上限与渲染超时；CJK 与项目回退字体作为它自己的静态资源发布（构建时从 `apps/web/public/fonts/share-card/` 复制，单一来源）。不绑定路由，`workers_dev` 与 `preview_urls` 关闭，无公开地址；不需要密钥、数据库或队列。

web 侧只换 `runtime.shareCardRenderer` 的实现：版式仍在 web 里用注册类型、主题与站点生成 React 元素，然后展开成只含原生标签的普通对象树（函数组件预先调用，`collectText` 已有同样的遍历），连同字体计划（是否需要 CJK、需要哪些项目字体）经 service binding 发给渲染 Worker。satori 支持直接传 `{ type, props }` 普通对象（[satori README](https://github.com/vercel/satori#use-without-jsx)，实施时核对）。web 调用设超时；渲染 Worker 忙或失败映射为现有的 503 + `Retry-After` 与 `no-store`。

- 地址与缓存不变：`v=<version>-<digest8>[-<指纹8>]`、R2 持久存储、Cache API 与 KV 撤销标记都在 web 里，渲染位置换了不影响地址；旧分享链接照常命中已存图片，未存的按同一地址重新渲染。
- 绑定缺失（例如新环境还没部署渲染 Worker）：分享卡能力判为不可用，只有卡片地址返回 503，分享页与其他页面不受影响（与插件绑定缺失的规则一致）。
- 版本契约：请求带 `version: 1`，渲染 Worker 只接受已知版本、否则报明确错误。发布顺序是渲染 Worker 先于 web；回滚 web 到旧 tag 时旧 web 自带渲染器，不依赖新 Worker。
- 不放 jobs：jobs 预算 950 只剩约 128 KiB，渲染引擎约 1.25 MiB，放不下，也会让队列消费和定时任务的冷启动变慢。
- 本地开发与 e2e：web 的 Vite Cloudflare 插件以 `auxiliaryWorkers` 同时运行渲染 Worker（[Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/reference/api/#interface-pluginconfig)，实施时核对）；现有 `share-card.spec.ts`、`share-cards.spec.ts` 不改用例即应通过。
- 成本：经 service binding 的调用不另计请求次数（[Service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)，实施时核对），渲染耗时从 web 转到新 Worker，总量不变。
- 预计节省：resvg 927.7 + 渲染块 263.5 + Inter 字体约 70，约省 **1.2–1.26 MiB**；web 只多一个几 KiB 的调用端。

### 3. 服务端文案：包里只留 en，其余语言按请求读字典

服务端构建加项目插件（与客户端 `locale-split.ts` 同一套解析，扩展出 ssr 模式）：每条文案模块只保留 en 函数；其他语言的分派改为查本隔离区已加载的字典 `serverMessage(locale, 序号, inputs)`。字典是 `dist/client/_data/messages/<locale>.json`（后台文案 `_data/admin-messages/<locale>.json`），内容是 Paraglide 编译前的原始模式串，由同一份 `messages/**` 生成；插件在构建时校验每条都是纯字符串加 `{参数}`，遇到复数、分支等变体直接让构建失败，避免运行时插值与 Paraglide 不一致。

- 加载时机：`features/i18n/request.server.ts` 在确定本次请求语言后、交给 Start 渲染前 `await ensureMessages(locale)`；后台路由额外加载后台字典。服务端显式指定其他语言的调用（例如按收件人语言生成的认证邮件）在调用前同样 `await ensureMessages(该语言)`。字典未加载就调用时抛错并记日志，绝不静默回退成英文——测试环境把这种情况当失败。
- 两站：东方站请求只会加载 zh-Hant / zh-Hans / ko / ja（en 不需加载），西方站只会加载 es。这就是「每个站只带自己用到的语言」在单个 Worker 里的做法：包里只有 en，其余按站按语言读取。
- 一致性：字典与客户端字典取自同一份编译输入；水合检查（`e2e/hydration.spec.ts`）与逐语言快照比对证明输出不变。缺键回退仍由现有 strict / message-scope 规则在构建期决定。
- 读取失败：动态页面返回 5xx + `no-store`，预渲染页不受影响。
- 预计节省：`paraglide/messages` 422 KiB 中 en 约占六分之一，留 70–90 KiB；后台文案 50 KiB 留 en 约一半。合计约省 **300–360 KiB**。

### 4. 不拆成东西两站各一个 web Worker

按站点各构建一个 Worker 能同时去掉对方站的内容和文案，但要把两个域名分到两套部署、两套健康检查与站点隔离门禁，账号、支付回调、后台、插件路由都要重新分配归属，发布流水线翻倍。前三步之后包已低于 5400，不需要付这个代价。

### 5. 紫微与农历库本次不做

`ziwei` 块 181.9 KiB 来自 iztro（含 i18next 与多语言包）、lunar-typescript、lunar-lite；tyme4ts 另有约 75 KiB。可做的是只打包用到的 iztro 语言、去掉与 tyme4ts 重复的农历库，估计省 80–150 KiB，但要改排盘引擎的依赖并逐一核对八字、紫微、农历结果，风险与收益不成比例。前三步完成后若实测仍高于 5400，再单独立项。

### 6. 预算随步下调

每一步的合并请求里，按 CI 上的实测值把 `scripts/worker-budget.json` 的 web 预算改成「实测向上取整到 50 再加 100」（不超过实测 + 150），并更新 `_说明`；`check-worker-budget-debt.mjs` 已保证只能往下调。第 2 步给 `share-renderer` 加预算行（实测 + 100）并把它加入 `INTRO_CAPS_KIB`。全部完成后 web 预算写 5400（若实测加余量更低就用更低值），删掉欠账说明和 docs/ci.md §3、docs/upgrades/0.25.0.md 中「本项目 8500」的例外说明。

### 预计结果

8400 − 内容 1900–2200 − 分享渲染 1200–1260 − 文案 300–360 ≈ **4600–5000 KiB**，能低于模板默认 5400。

## Risks / Trade-offs

- [内容拆分漏掉同步读取正文的地方] → 索引类型去掉正文字段，类型检查列全所有读取点；再加守卫测试：服务端构建产物中不得出现任一集合的正文字段（按已知长文本片段抽样搜索）。
- [预渲染输出意外变化] → 每步合并前构建两次（改动前后），逐字比对全部预渲染 HTML 与站点地图（忽略构建日期），差异必须为零。
- [文案字典与 Paraglide 插值不一致] → 构建期只允许纯字符串 + `{参数}`，并对每种语言每条文案做「原函数输出 == 字典插值输出」的全量比对测试。
- [忘记为显式语言加载字典] → 未加载即抛错，测试与 e2e 中直接失败；搜出全部 `m.*(…, { locale })` 的服务端调用点逐个补加载。
- [渲染 Worker 不可用] → 只影响未缓存的卡片，返回 503 让平台稍后重试；分享页与已缓存卡片不受影响。staging 冒烟加一张测试分享卡的请求。
- [新增一个线上 Worker 要盯] → 它无状态、无密钥、无公开地址；发布核对与 web、jobs 一样核对它的当前版本。
- [与模板分叉] → 分享渲染 Worker 与两个拆分插件为项目自有文件；`server.ts`、两份发布工作流是已改动过的模板文件，差异记在提交说明与 docs/02，模板同步时保留。这套做法对模板同样有用，是否回报给模板由使用者决定。

## Migration Plan

三步各自一个合并请求、各自发版，顺序按「收益大且只改代码」优先：

1. **内容正文按需读取**（不动发布流水线）——上线后预算降到约 6350。
2. **分享渲染 Worker**（新增应用与发布步骤）——先在 staging 跑通再发生产；上线后预算降到约 5150。
3. **服务端文案按语言读取**——上线后预算降到 5400 以下的实测加余量（约 4900）。

第 1、2 步改动的文件不重叠，可以在两个工作树里并行开发，按 1→2 顺序合并（两者都改 `worker-budget.json`，后合并的按实测重设）。

回滚：每步回滚都是重新发布上一个 tag。内容与文案的数据文件随 Worker 版本一起回滚；分享渲染回滚 web 后旧版自带渲染器，新 Worker 闲置即可，不需要删除。

## Open Questions

- 无需使用者决定的业务取舍。唯一对外的动作是「是否把这套做法作为问题报告回报给模板仓库」，按项目约定先起草报告给使用者看，同意后再提交。
- 第二份独立方案未取得：本次调用 Gemini（`agy -p`）时账号所在地区不可用，方案只有这一份。
