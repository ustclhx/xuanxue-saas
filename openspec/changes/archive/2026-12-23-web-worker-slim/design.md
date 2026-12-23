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
- `run_worker_first` 覆盖 `/*`（排除 `/assets/*`、字体、图片等），所以新增的内部数据路径默认先进 Worker，可以在 Worker 里一律 404；Worker 自己经 `env.ASSETS.fetch` 读取不受影响。`/_site` 已是同类内部前缀（`features/site/internal-path.ts` 的 `isInternalSitePath`）。判断前先规范化（逐层解码、转小写、合并斜杠、去一段语言前缀），站点闸门在任何跳转之前改写到本站 404，环境校验失败时也返回 404（审查 #460 P2）；各种请求的分流见决策 1。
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
- 不做紫微与农历库瘦身（见决策 5），除非瘦身后实测仍高于 5400。
- 不改 jobs。客户端首页包不是本次目标；客户端按语言拆分扩到全部非默认语言原为第三阶段的可选任务，随第三阶段一起不做（见决策 3）。
- 不改构建期静态分享图（`dist/client/og/`，Node 渲染）。

## Decisions

### 1. 内容正文放 Workers 静态资源，按条读取

服务端构建（只 ssr 环境）加项目插件 `content-split`：对 `content-collections` 的每个集合，按集合登记的索引字段白名单生成「索引模块」留在包里，其余字段按条写成 `dist/client/_data/content/<集合>/<locale>/<key>.json`。服务端用 `loadContent(collection, entry)` 读取正文：经 `env.ASSETS.fetch` 取同版本文件，隔离区内按条缓存（上限按条数与 UTF-8 字节数双重限制，先进先出），只缓存已读完的结果：未完成的读取不跨请求共用——Workers 的 I/O 属于发起它的请求，另一请求等待它可能永远挂起或随原请求取消而失败（审查 #460 P1）；同一条在冷启动时并发多读一次可以接受。以后若做决策 3 的文案字典，缓存同样遵守这一条。

- 索引类型去掉正文字段，凡是同步读取正文的地方类型检查直接报错，逐个改成在 server function / loader 里 `await` 读取——改动点由类型检查列全，不靠人工搜。
- 预渲染时 preview 服务同样有 `ASSETS`（dist/client），插件在 ssr 构建 `writeBundle` 时写出正文文件，早于预渲染。
- `_data` 加入内部前缀（与 `/_site` 同一判断），公开请求一律 404：环境正常时，接受 HTML 的 GET/HEAD 得到本站风格的 404；其他方法、不接受 HTML 的请求或环境校验失败时是纯文本 404 + `no-store`。
- 读取失败：server function 与整页渲染都固定为 503 + `no-store`，失败结果不缓存，客户端走现有兜底错误界面；预渲染页不经过这条路径，不受影响。读取路径不查库。
- 首屏与 SEO：直接打开的公开页是预渲染 HTML，不变；客户端导航多一次同机房静态资源读取（隔离区缓存命中后为零），预计增加几毫秒。站点地图与内链只用索引字段，仍同步计算。
- 成本：经绑定读取静态资源不计费（[Pricing](https://developers.cloudflare.com/workers/platform/pricing/#static-assets)，实施时核对）；不新增数据库查询。
- 备选：R2——不随 Worker 版本原子生效，回滚会读到新数据，还要额外的上传与清理步骤和读请求费用；KV——同样不随版本、最终一致、写入要另起流程。都不选。
- 本地开发、构建期与单元测试：`vite dev` 下 `ASSETS` 转发给 Vite，没有 `dist/client/_data`；读取层在开发与 Node 测试环境直接读 `.content-collections/generated` 的同一份数据（只换数据来源，读取接口与缓存逻辑相同，不是另一条业务路径），线上与 `vite preview`（含预渲染）走 `ASSETS`。
- 顺带外置解锁邮件文案：`features/readings/optin-email.ts` 静态导入六语 `readings-email.json`（约 48 KiB gzip），它只在服务端异步发信时用到，改为同样从 `_data/readings-email/<locale>.json` 读取（采纳 Gemini）。
- 预计节省：内容集合 2393 KiB 中留下 5–8% 的索引，约省 **1.9–2.2 MiB**；加邮件文案约 45 KiB。

### 2. 分享卡渲染移到新的 `xuanxue-share-renderer` Worker

新应用 `apps/share-renderer`：一个只导出 `WorkerEntrypoint` 的 Worker，RPC 方法 `render({ version, element, fonts })` 返回 PNG 字节。它包含 cf-workers-og（satori + resvg wasm）、Inter 西文字体、并发上限与渲染超时；CJK 与项目回退字体作为它自己的静态资源发布（构建时从 `apps/web/public/fonts/share-card/` 复制，单一来源）。不绑定路由，`workers_dev` 与 `preview_urls` 关闭，无公开地址；不需要密钥、数据库或队列。

web 侧只换 `runtime.shareCardRenderer` 的实现：版式仍在 web 里用注册类型、主题与站点生成 React 元素，然后展开成只含原生标签的普通对象树（函数组件预先调用，`collectText` 已有同样的遍历），连同字体计划（是否需要 CJK、需要哪些项目字体）经 service binding 发给渲染 Worker。satori 支持直接传 `{ type, props }` 普通对象（[satori README](https://github.com/vercel/satori#use-without-jsx)，实施时核对）。web 调用设超时；渲染 Worker 忙或失败映射为现有的 503 + `Retry-After` 与 `no-store`。

- 地址与缓存不变：`v=<version>-<digest8>[-<指纹8>]`、R2 持久存储、Cache API 与 KV 撤销标记都在 web 里，渲染位置换了不影响地址；旧分享链接照常命中已存图片，未存的按同一地址重新渲染。
- 绑定缺失（例如新环境还没部署渲染 Worker）：分享卡能力判为不可用，只有卡片地址返回 503，分享页与其他页面不受影响（与插件绑定缺失的规则一致）。
- 版本契约：请求带 `version: 1`，渲染 Worker 只接受已知版本、否则报明确错误。发布顺序是渲染 Worker 先于 web；生产与预发都在迁移和任何部署之前核对目标提交与线上渲染 Worker 的协议版本，不同或无法确认即停（首次上线放行，拆分前的旧 tag 跳过）；web 回滚到拆分前的版本时自带渲染器，不依赖新 Worker。
- 不放 jobs：jobs 预算 950 只剩约 128 KiB，渲染引擎约 1.25 MiB，放不下，也会让队列消费和定时任务的冷启动变慢。
- 本地开发与 e2e 的多 Worker 联调：首选 web 的 Vite Cloudflare 插件 `auxiliaryWorkers` 在同一进程里同时运行渲染 Worker（已装的 @cloudflare/vite-plugin 1.62.4 类型里有该配置；[Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/reference/api/#interface-pluginconfig)，实施时核对），`pnpm dev` 与 Playwright 的 webServer 命令都不用改。若它与现有 worktree 端口、`addDevModuleRouting` 或 e2e 配置冲突，退到「本地直连」：另起 `wrangler dev` 运行渲染 Worker，web 经本地开发注册表（dev registry）按同名服务绑定连过去，由根 dev 脚本一起启动和结束。两种方式 web 代码都只认 `SHARE_RENDERER` 绑定，不为开发另写渲染路径。现有 `share-card.spec.ts`、`share-cards.spec.ts`、`ui-preview.spec.ts` 不改用例即应通过。
- 统一部署（定案）：渲染 Worker 纳入 `deploy-staging.yml` 与 `deploy-production.yml`，与 web、jobs 同一条流水线：资源解析（`scripts/deploy/resources.mjs`，生产只查找、staging 可创建）生成它的部署配置；在 jobs 之后、web 之前构建与部署并写 `WRANGLER_OUTPUT_FILE_PATH`；`verify-activation.mjs` 核对它的当前部署只有本次版本且占 100%；`check-worker-budget` 给它单独预算行；`scripts/ci/workflows.test.mjs` 与 `scripts/production/*.test.mjs` 按新顺序断言；`check-wrangler-envs.mjs` 校验 web 三段都声明了绑定、且指向对应环境的渲染 Worker 名。不单独手工维护。
- 发布令牌：服务绑定要求被绑定的 Worker 先存在，首次发布会由流水线创建新 Worker。现有 `CLOUDFLARE_API_TOKEN`（Workers Scripts Edit）按官方说明可以创建新脚本，但未实测——列为第二阶段 staging 发布前的核对项（只读查询令牌权限；不够时停下找使用者，属「修改权限」）。
- 成本：经 service binding 的调用不另计请求次数（[Service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)，实施时核对），渲染耗时从 web 转到新 Worker，总量不变。
- 预计节省：resvg 927.7 + 渲染块 263.5 + Inter 字体约 70，约省 **1.2–1.26 MiB**；web 只多一个几 KiB 的调用端。

### 3. 服务端文案按请求语言读取：不做（2026-12-23 决定）

不做的理由：

- 目标已经达到：前两步上线后 web 包 gzip 从 8400 KiB 降到 4785 KiB（本机；CI 4819），是原来的 57%，已低于模板默认 5400，也超过了「降到六到七成」的要求。
- 收益小、代价大：预计只再省 300–360 KiB，却要让每次非英文页面渲染和各语言邮件都多依赖一次静态资源读取；读取失败时非英文动态页面会整页报错。

重新考虑的条件：web 包体积再次接近预算（4900 KiB），且没有风险更小的瘦身办法时，另起 change，从下面保留的原方案开始。

原方案（未实施，留作参考）：


服务端构建加项目插件（与客户端 `locale-split.ts` 同一套解析，扩展出 ssr 模式）：每条文案模块只保留 en 函数；其他语言的分派改为查本隔离区已加载的字典 `serverMessage(locale, 序号, inputs)`。字典是 `dist/client/_data/messages/<locale>.json`（后台文案 `_data/admin-messages/<locale>.json`），内容是 Paraglide 编译前的原始模式串，由同一份 `messages/**` 生成；插件在构建时校验每条都是纯字符串加 `{参数}`，遇到复数、分支等变体直接让构建失败，避免运行时插值与 Paraglide 不一致。

- 加载时机：`features/i18n/request.server.ts` 在确定本次请求语言后、交给 Start 渲染前 `await ensureMessages(locale)`；后台路由额外加载后台字典。服务端显式指定其他语言的调用（例如按收件人语言生成的认证邮件）在调用前同样 `await ensureMessages(该语言)`。字典未加载就调用时抛错并记日志，绝不静默回退成英文——测试环境把这种情况当失败。
- 两站：东方站请求只会加载 zh-Hant / zh-Hans / ko / ja（en 不需加载），西方站只会加载 es。这就是「每个站只带自己用到的语言」在单个 Worker 里的做法：包里只有 en，其余按站按语言读取。
- 一致性：字典与客户端字典取自同一份编译输入；水合检查（`e2e/hydration.spec.ts`）与逐语言快照比对证明输出不变。缺键回退仍由现有 strict / message-scope 规则在构建期决定。
- 读取失败：动态页面返回 5xx + `no-store`，预渲染页不受影响。
- 字典按语言而不按「站点 × 语言」切：es 只有西方站用，zh-Hant / zh-Hans / ko / ja 只有东方站用，两站共用的只有 en，而 en 内置在包里；再按站切只能去掉少量跨站键，换来的是维护站点归属表与清理共用键（如 `numerology_*`）的风险，不采纳 Gemini 的这一点。
- 并发：字典缓存按语言为键存在隔离区的 `Map` 里，每次调用按当前请求的语言（Paraglide 的请求上下文）查表，不复用客户端「单槽已加载语言」的写法，东西两站并发请求不会串语言（采纳 Gemini 的提醒，写成测试）。
- 预计节省：`paraglide/messages` 422 KiB 中 en 约占六分之一，留 70–90 KiB；后台文案 50 KiB 留 en 约一半。合计约省 **300–360 KiB**。
- 可选（客户端，第三阶段顺带）：客户端 `locale-split.ts` 目前只拆 es、ja；扩到全部非 en 语言后，西方站访客不再下载东方语言、东方站访客只下载当前语言，Gemini 估首页包可降约 30–35 KiB（推测，待实测）。与服务端拆分同一套插件，做完由 `check-home-bundle.mjs` 实测，降了就收紧首页脚本预算；不影响 Worker 预算，单独提交、可单独回滚。

### 4. 不拆成东西两站各一个 web Worker

按站点各构建一个 Worker 能同时去掉对方站的内容和文案，但要把两个域名分到两套部署、两套健康检查与站点隔离门禁，账号、支付回调、后台、插件路由都要重新分配归属，发布流水线翻倍。前两步之后包已低于 5400，不需要付这个代价。

### 5. 紫微与农历库本次不做

`ziwei` 块 181.9 KiB 来自 iztro（含 i18next 与多语言包）、lunar-typescript、lunar-lite；tyme4ts 另有约 75 KiB。可做的是只打包用到的 iztro 语言、去掉与 tyme4ts 重复的农历库，估计省 80–150 KiB，但要改排盘引擎的依赖并逐一核对八字、紫微、农历结果，风险与收益不成比例。前两步完成后实测已低于 5400，不立项。

### 6. 预算随步下调

每一步的合并请求里，按 CI 上的实测值把 `scripts/worker-budget.json` 的 web 预算改成「实测向上取整到 50 再加 100」（不超过实测 + 150），并更新 `_说明`；`check-worker-budget-debt.mjs` 已保证只能往下调。第 2 步给 `share-renderer` 加预算行（实测 + 100）并把它加入 `INTRO_CAPS_KIB`。两步完成后 web 预算为 4900（CI 实测 4819），没有目标提交可对照时的上限改为模板默认 5400，并删掉欠账说明和 docs/ci.md §3、docs/upgrades/0.25.0.md 中「本项目 8500」的例外说明。

### 7. 验收补充：静态资源读取延迟与失败降级

- 延迟测法：读取层每次记一条结构化日志 `content.read`（字段：集合、`ms`、`source: memory|assets`、`ok`）。每阶段上线 staging 后，用脚本对两站各发 200 次客户端导航用的 server function 请求（随机条目、各语言），其中先在新版本刚生效时取首轮请求作冷读样本，再重复同一批条目取热读样本；用 `wrangler tail --format json` 收集日志算分位数。总耗时要用新旧两个版本的预览地址，把同一请求同时发给两边成对比较；隔几小时单独测的基线受网络波动影响，不可比。staging 证据写入 `EVIDENCE_DIR`。
- 阈值：正文首次读取（部署后某地区第一次读某篇，走 `ASSETS`）p95 ≤ 200 ms（原定 50 ms，主人 2026-12-23 确认改为 200 ms）；热读（内存命中）p95 ≤ 1 ms；同一批 server function 的总耗时 p95 比上一版本增加不超过 30 ms。分享渲染（第二阶段）首次渲染 p95 比迁移前增加不超过 300 ms。不达标不发生产，先查原因。
- 正文读取实测（预发，2026-12-22）：首次读取 p95 184 ms、中位 129 ms；第二轮重放同一批请求，冷读 p95 8 ms、中位 5 ms；内存命中 0 ms。总耗时新旧成对 600 对，中位差 4 ms；p95 因网络波动无法判定是否在 30 ms 以内。
- 分享渲染实测（预发，2026-12-22）：首次渲染四轮 p95 为 514 / 536 / 790 / 1266 ms（中位 663），迁移前三轮 p95 中位 584 ms，按中位比增加约 79 ms，在 300 ms 以内；单轮之间波动大。
- 失败降级与 public-site-availability 一致：预渲染页由项目闸门在环境校验与运行时之前从 `ASSETS` 直接返回，不经过读取层；数据库不可达时读取层不受影响（不查库）；读取失败只让需要该数据的动态请求返回带导航的兜底错误界面（503 + `no-store`），不出现部分内容、英文替代或键名。验收用例：本地以不可达的数据库连接串、并让测试夹具使 `ASSETS` 读取失败，分别打开两站首页、塔罗牌义页、生肖配对页、月相 `?year=` 页并做客户端导航，核对上述表现。

### 预计与实际结果

原预计（含未做的文案一步）：8400 − 内容 1900–2200 − 分享渲染 1200–1260 − 文案 300–360 ≈ 4600–5000 KiB。

实际（web gzip，KiB；最终值 2026-12-23 在主分支 f26b958e3 上本机构建实测，CI 为 #462 完整检查）：

| 步骤 | 预计节省 | 本机实测 | 本机节省 | CI 实测 | CI 节省 |
|---|---|---|---|---|---|
| 起点（cb69a3b23） | — | 8399.7 | — | 8437 | — |
| 内容正文按需读取（含解锁邮件文案） | 1900–2200 | 6058.1 | 2341.6 | 6099.5 | 约 2338 |
| 分享卡渲染移到独立 Worker | 1200–1260 | 4784.5 | 1273.6 | 4818.5 | 1280.9 |
| 服务端文案按语言读取 | 300–360 | 不做 | — | 不做 | — |
| 合计 | 3100–3460（不含文案） | **4784.5** | 3615.2（43%） | **4818.5** | 约 3618（43%） |

表中按「先内容、后渲染」的顺序计算；实际合并顺序是分享渲染（#459）先于内容正文（#460）。其余 Worker 本机实测：jobs 822.4 / 950，share-renderer 1232.5 / 1350 KiB。

## Risks / Trade-offs

- [内容拆分漏掉同步读取正文的地方] → 索引类型去掉正文字段，类型检查列全所有读取点；再加守卫测试：服务端构建产物中不得出现任一集合的正文字段（按已知长文本片段抽样搜索）。
- [预渲染输出意外变化] → 每步合并前构建两次（改动前后），逐字比对全部预渲染 HTML 与站点地图（忽略构建日期），差异必须为零。
- [渲染 Worker 不可用] → 只影响未缓存的卡片，返回 503 让平台稍后重试；分享页与已缓存卡片不受影响。staging 冒烟加一张测试分享卡的请求。
- [新增一个线上 Worker 要盯] → 它无状态、无密钥、无公开地址；发布核对与 web、jobs 一样核对它的当前版本。
- [与模板分叉] → 分享渲染 Worker 与内容拆分插件为项目自有文件；`server.ts`、两份发布工作流是已改动过的模板文件，差异记在提交说明与 docs/02，模板同步时保留。这套做法对模板同样有用，是否回报给模板由使用者决定。

## Migration Plan

两步各自一个合并请求、各自发版，顺序按「收益大且只改代码」优先：

1. **内容正文按需读取**（不动发布流水线）——上线后预算降到约 6350。
2. **分享渲染 Worker**（新增应用与发布步骤）——先在 staging 跑通再发生产；上线后预算降到约 5150。

原定第三步「服务端文案按语言读取」不做（决策 3）；前两步上线后预算已降到 4900。

第 1、2 步改动的文件不重叠，可以在两个工作树里并行开发，按 1→2 顺序合并（两者都改 `worker-budget.json`，后合并的按实测重设）。

第二阶段首次上线顺序：
1. 核对发布令牌能创建新 Worker（只读）。
2. 合并到 main → staging 流水线依次部署 jobs、`xuanxue-share-renderer-staging`（首次创建）、web-staging（此时才带 `SHARE_RENDERER` 绑定）；staging 冒烟与延迟测量通过。
3. 打 tag → 生产流水线同样先部署 `xuanxue-share-renderer-production`，再部署绑定它的 web；任何一步失败，后面的不部署，线上 web 仍是自带渲染器的旧版。

第二阶段回滚顺序：先只回滚 web（用 `wrangler rollback` 把 web 切回目标版本，不是重发上一个 tag；拆分前的 web 自带渲染器，拆分后的须与线上渲染 Worker 协议相同），jobs 与渲染 Worker 保留不动、不删除；只有渲染 Worker 自身的新版本出问题而 web 正常时，才单独把渲染 Worker 回滚到上一版本（版本契约不变的前提下）。不能先删或先回滚渲染 Worker 再处理 web，否则仍在线的新 web 会失去绑定目标。

回滚：常规回滚都是只把 web 切回上一版本，内容正文的数据文件随 Worker 版本一起回滚；回到拆分前的 web 后渲染 Worker 闲置即可，不需要删除。重发整条旧 tag 会依次重新部署 jobs、渲染 Worker 与 web，只适用于与线上渲染 Worker 协议相容的 tag，协议不同或无法确认时流水线在构建与迁移前停下（拆分前的 tag 跳过核对与渲染 Worker 的部署）。操作步骤见 docs/runbooks/production-xuanxue.md「分享卡渲染 Worker 的上线与回滚顺序」。

## Open Questions

- 无需使用者决定的业务取舍。唯一对外的动作是「是否把这套做法作为问题报告回报给模板仓库」，按项目约定先起草报告给使用者看，同意后再提交。
- 已定：单 web Worker（不拆东西两站）；服务端文案仍全部留在包里（决策 3 不做）；渲染 Worker 纳入两条发布流水线统一部署。

## 与 Gemini 独立方案的对照

以下是方案阶段的对照记录；其中第三阶段（服务端文案与客户端按语言拆分）后来决定不做，见决策 3。

Gemini 独立方案（同一提交实测 8399.70 KiB）与本方案的三块做法一致。逐条对照：

- 一致：内容正文放同版本 Workers 静态资源、包里只留索引、内部路径对外 404、回滚随版本；分享渲染放新 Worker 经服务绑定调用、不放 jobs、地址缓存与旧链接不变；不拆东西两个 web Worker；文案只允许纯字符串加 `{参数}`、构建期校验；服务端 en 内置；三阶段同一顺序。
- 采纳：解锁邮件六语文案顺带外置（约 45 KiB，决策 1）；本地开发与测试直接读生成目录（决策 1）；多 Worker 本地联调的退路（决策 2）；发布令牌能否创建新 Worker 列为核对项（决策 2）；字典按语言隔离、并发不串语言的测试（决策 3）；客户端拆分扩到全部非默认语言作为第三阶段可选任务（决策 3）；staging 实测冷热读取延迟、数据库不可达且静态资源读取失败时的降级验收（决策 7）；`check-site-isolation`、`audit:seo`、`check:links`、`check:i18n-seo` 加入验收。
- 不采纳：
  - 塔罗工具六语词条（`packages/tarot` 约 37 KiB）外置：只省约 25–30 KiB，却要改塔罗页面、抽牌状态等同步渲染的客户端组件，收益太小；本次不做，若最终仍高于目标再说。
  - 字典按「站点 × 语言」切并清理跨站键：理由见决策 3，按语言切已等价于按站读取。
  - 生产构建排除 `/dev/ui` 组件预览（约 40–60 KiB）：属于模板功能，与本次目标无关，不顺手做。
  - 渲染接口用 `POST /render`：选 Worker RPC 方法，类型检查覆盖两端、无需地址约定。
  - 渲染 Worker 部署放在 jobs 之前：放在 jobs 之后、web 之前效果相同，且保持现有「jobs 先于 web」的流水线结构与测试，改动更少。
- 数字差异：Gemini 用「从整包剔除模块后整体重算 gzip」得到更精确的边际节省（内容 2412、渲染 1277 KiB），估最终 4350–4440 KiB；本方案按分组单独压缩并留余量估 4600–5000 KiB。两者都低于 5400，以每阶段 CI 实测为准。
