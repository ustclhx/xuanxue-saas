# CI 规范

目标：PR 检查约 5 分钟内出结果，合并到 staging（模板与带预发的项目）约 3 分钟；整套检查每个 PR 只在合并前跑，控制 Actions 用量。改 workflow 前先读本文。
衍生项目同步模板时沿用同一套规则；项目自己新增的 workflow 也按本文写。
本项目同步模板的 workflow 时：采纳模板对 `ci.yml` 等的改动，但保留本项目自有的生产部署（`deploy-production.yml` 中两站发布与验收步骤）、生产备份（`backup-production.yml`）和 nightly 的每周频率（§8），三方合并冲突时以本项目这几处为准。
本项目已删除自托管交付层（`selfhost-*` workflow 与 `ci.yml` 的 Node 目标 `node-web`、`node-jobs`、`node-build`），下文涉及它们的段落只是模板说明，同步时不加回；`scripts/ci/workflows.test.mjs` 在这些 job 与 workflow 不存在时跳过对应核对。

## 1. 合并前必须通过的检查

- **必须通过**：`CI` workflow 的总检查 `CI result`（汇总全部 job，含 `tested-tree <tree>`）。本项目没有模板专用的 `Template release checks`。
- **合并请求必须通过**：`PR description` 工作流里的 `UI copy review recorded`（`.github/workflows/pr-description.yml`，
  判断规则见 `scripts/ci/check-ui-copy-review.mjs`，与 MemeWhirl 同一份，本仓库只改文件顶部的 `REPO_CONFIG`）。
  改了界面文字时，说明里「界面文字 Neon 复审」一栏的三项（文案改动、Neon 原始意见、采纳和未采纳）都要写实际内容，
  提示写在注释里不算；说明改动也会重跑。模板见 `.github/pull_request_template.md`。
  本仓库算界面文字的：`apps/web/messages` 与 `apps/web/messages-admin`、插件 `messages` 与 `messages-admin`、`apps/web/src/features` 下的 `copy.ts`、`*-copy.ts` 与 `copy/`（类型声明除外）、
  `packages/email/src` 的文案与模板、`template.config.ts` 的展示字段，以及页面组件（`apps/web/src`、插件 `src`、`packages/ui/src` 的 `.tsx`）
  改动前后的文案值；`apps/web/content` 的长篇内容不算。已知局限见该脚本开头与合并请求说明。
- 分支保护按**检查名**匹配，检查名就是 job 的 `name`（没有 `name` 时是 job id），不是 workflow 名；两项的 job 名都写死在 workflow 里，改名时同步分支保护。
- `CI result` 只在整套检查（`full`）、只改文档（`docs`）与 main 复用（`reuse`）时出现；未打「可以合并」标签的 PR 只有同一 job 改名的 `CI quick checks`，
  加了其他标签时是 `CI ignored label`，分支保护会一直等待 `CI result`（见 §2）。这两个名字都不设为必需检查。
- **触发时必须通过**：`Selfhost images`、`Selfhost disabled features`、`Selfhost deployment gates`。
  它们只在改到自建部署相关路径（见 §5）或打 `template-v*` 标签时运行，前两项在 PR 上还要带「可以合并」标签；没有触发或按规则跳过不阻塞合并，
  不设为分支保护的必需检查，模板发版闸门也不读取它们。
- `PR description` 要在编辑说明时重跑，`Template release checks` 是生成器会删掉的模板专用文件，所以两者不并进 `ci.yml`；它们各约 1 分钟。
  `Template release checks` 按与 CI `docs` 模式相同的规则判断，只改文档时跳过发版脚本测试、只做迁移、项目自有文件（与最近发布版本比，改了就失败）与升级说明的校验，检查照常给出结果。
- 分支保护（或规则集）只需把 `CI result`、`UI copy review recorded` 设为必需检查；仓库目前不设分支保护，协调者按上述规则判断「全绿」后合并，不等未触发或与本 PR 无关的检查。

## 2. CI 模式与合并前整套检查

`ci.yml` 的第一个 job `changes`（`scripts/ci/plan.mjs`）决定本次模式，判断不了一律回退 `full`：

| 模式 | 条件 | 运行内容 |
| --- | --- | --- |
| `docs` | 变更全部是 `docs/**`、`openspec/**`、根目录 `*.md`、`.agents/.claude/.omp` 下的 `.md` | `lint` 只跑 `pnpm check:docs`（biome、第三方登记表、升级说明里的核验 SQL、技能一致性这些读取文档与技能的校验），不跑测试；main 上的 push 另跑 Node 目标三项 |
| `fast` | PR 含代码或配置，且没有「可以合并」标签 | 快检查：`lint`、`build` 只做类型检查、`test-packages` 与 `test-web` 只跑单元测试（连接串留空，集成测试自动跳过） |
| `full` | PR 有「可以合并」标签；main 上不能复用的 push；手动运行 | 全部任务（整套检查）；Node 目标三项见下 |
| `reuse` | main 上的 push，提交树与其 PR 最近一次成功 CI 测过的合并树完全相同 | 跳过 Node 目标以外的重任务，Node 目标三项照跑，成功后触发 staging（带预发的仓库） |

- **Node 目标**（`node-web`、`node-jobs`、`node-build`）由 `plan.mjs` 另输出的 `node` 决定，不随每次整套检查都跑：
  PR 的整套检查只在改动命中 `Selfhost images` 的路径表时跑：`plan.mjs` 用根依赖 `yaml` 解析 `selfhost-images.yml` 的 `on.pull_request.paths`（main push 以锚点引用同一份，不另抄），
  `changes` 只在带「可以合并」的 PR 上为此安装依赖；解析不出非空的纯字符串列表时照跑三项。
  main 上的每次 push 都跑这三项，`full`、只改文档的 `docs` 和复用的 `reuse` 推送都跑，所以每个 main 提交（也就是每个可发版提交）都有 Node 结果；手动运行跑全部 job，判断不了时也跑。
  CI 不由 `template-v*` 标签触发：标签打在已通过 main CI 的提交上，发版闸门看的就是那次 main CI。
  按规则跳过的三项显示为 skipped，`tested-tree` 与 `CI result` 都把它当作通过。PR 上改了应用源码而没命中路径表时，Node 目标要到合并后的 main push 才验，
  出问题在 main 上修。
  仓库有没有这三项看 `ci.yml` 的 `changes` 作业 `plan` 步骤里显式声明的 `CI_NODE_JOBS`（空格分隔的 job id），`plan.mjs` 只读这个声明、不在运行时解析 YAML，所以不装依赖的运行也判得准；声明与实际 job 一致由 `scripts/ci/workflows.test.mjs`（`pnpm check`）核对。
  删掉了这三项的项目（衍生项目删掉自托管交付层）把声明写成 `''`：PR、main push、手动运行和计划失败回退时 `node` 都为 false，带标签的 PR 不读路径表，计划说明不提 Node 目标；没有这条声明时按有处理。

- **合并前整套检查**用标签触发：协调者审阅后给 PR 打「可以合并」标签（`labeled` 事件），本次运行走 `full`；之后同一 PR 的每次推送都带着标签，继续走 `full`。
  选标签而不是合并队列：合并由协调者手工逐个进行，标签不需要分支保护也能用，合并队列还要求 workflow 改听 `merge_group` 事件。标签名由 `plan.mjs` 的 `READY_LABEL` 决定，改名时同步本文与仓库标签。
- 打标签的整套运行在同一棵合并树上产生 `tested-tree <T>`，合并后 main 的 push 据此 `reuse`，不再重跑；没打标签直接合并时 main 回退 `full`，仍在部署前跑全套。
- PR 上加其他标签也会触发一次运行，但只跑几秒钟的 `result`（显示为 `CI ignored label`），不跑任何检查；它按 `run_id` 单独分组，
  不会取消正在跑的整套检查，`plan.mjs` 的复用判断也跳过这类运行。标签字面量在 `ci.yml` 与两个 Selfhost workflow（§5）里写了几处，由 `scripts/ci/workflows.test.mjs` 核对与 `READY_LABEL` 一致。
- 只改文档时生成器对文档的处理（如 `template-only` 标记）不在 PR 上测；Nightly 的 `create-project-verify` 与下一次整套检查会覆盖。
- `apps/`、`packages/`、`scripts/`、`deploy/` 下的 `.md/.mdx` 不算文档（内容集合与测试夹具会读取）。
- 衍生项目可在 `.github/ci-docs-paths.json` 中配置由以 `/` 结尾的仓库相对目录前缀组成的数组（例如 `["doc/"]`），将这些目录加入文档路径。
- `reuse` 的条件全部满足才成立：提交恰好是一个本仓库 PR 的合并提交；该 PR head 最近一次 CI 已完成且成功；
  该次运行恰好有一个成功的 `tested-tree <T>` job；`T` 等于本次提交树。PR 合并后 main 有其他提交时自然回退 `full`。
- 手动运行 `ci.yml` 并填 `probe_sha` 可只打印某个提交的复用判断（本次运行仍为 `full`，不部署）。
- 被跳过的 job 不影响 workflow 结论；带预发的仓库，`deploy-staging` 只看 CI 是否成功。

## 3. 任务拆分与缓存

- `ci.yml` 拆为 `lint`、`build`、`test-packages`、`test-web`、`test-web-without-plugins`、`node-web`、`node-jobs`、`node-build`、`e2e-smoke` 并行，
  共用 `.github/actions/setup-workspace`（安装约 20–30 秒），最后由 `result` 汇总成 `CI result`。新增检查放进已有 job，确有并行收益再拆新 job；
  增删 job 时同步 `tested` 与 `result` 的 `needs`，并决定它属于快检查还是只在 `full` 跑。
- 依赖缓存：`setup-workspace` 与 `prepare-local-tests` 经 `actions/setup-node` 的 `cache: pnpm` 缓存 pnpm store，键含 `pnpm-lock.yaml` 的哈希；
  需要安装依赖的 workflow 都用这两个 action，不直接 `pnpm install`。自建执行机的 store 留在本机，不下载缓存。
- `build` 在 `pnpm build` 之后运行构建后链接图检查 `pnpm --filter @xuanxue/web check:links`
  （[站内链接规范](seo-internal-linking.md)）：复用同一 job 的 web 生产构建产物启动 `vite preview` 抓取，
  不重复构建、不需要数据库，模板约 30 个地址实测约 5 秒。
  随后运行项目自有的多语言 SEO 验收 `pnpm --filter @xuanxue/web check:i18n-seo`（`apps/web/scripts/check-i18n-seo.mjs`，
  多语言 SEO 规范 ML-01～ML-10 的验收项，另查每个可索引页面 JSON-LD 地址字段（`@id`、`url`、`item`、`sameAs` 等）的值都在本页域名下，
  schema.org 词表值和描述文字里出现的网址不在地址字段里、不查），同样复用该构建产物，有违规即失败。覆盖站点地图列出的页面及其 hreflang 语言版本，
  不沿站内链接另行抓取；结构化数据的站点已在类型层面必填（`structured-data.ts`），这项检查是第二道。
  之后运行站外旧地址检查 `pnpm --filter @xuanxue/web check:legacy-paths`（`apps/web/scripts/check-legacy-paths.mjs`），
  对增长官交来的 AI 与非 200 落地地址逐条请求、逐跳核对：有对应页的一次 301 后 200，没有对应页的直接 404。`e2e-smoke` 跑的是 `vite dev`，没有生产产物，不放在那里。
  合并前冒烟 `e2e-smoke` 用矩阵分成 `smoke-1`、`smoke-2` 两份在两台机器上并行，各有自己的临时数据库；分组是 `playwright.smoke.config.ts` 里的两个 Playwright 项目，每个用例文件只写进一份，新增文件放较短的那份。
  不用 `--shard`：它按条数切，按 2026-12-23 的 CI 日志推算，慢机器上第一份 6.2–6.5 分钟、第二份约 5 分钟，用例增减时文件还会换边。用例之前由 `e2e/smoke-warmup.ts` 预热开发服务器，每份的第一条用例不用承担冷启动。
  每份的上限：Playwright 8 分钟（命令里的 `--global-timeout`）< 冒烟步骤 10 分钟 < job 16 分钟；慢机器上两份各约 5.8 分钟，其中开发服务器启动与预热约 1.8 分钟（2026-12-23 CI 实测，按文件折算）。三层顺序、矩阵只有写死的 `part` 且与项目一一对应、没有按份跳过或吞掉失败的写法、报告不重名都由 `scripts/check-nightly.mjs` 核对；`scripts/check-playwright-local.mjs` 按各配置的实际清单核对 `e2e/` 下每个用例文件都有配置在跑、冒烟两份不含同一个文件；冒烟里跑、别的配置也在跑的文件登记在它的 `SMOKE_REQUIRED`，从冒烟里漏掉或没登记都报错。某份实测超过 6 分钟时，先查慢在哪里，再在两份之间挪文件或加一份。
  总检查 `CI result` 在整套检查里要求每个 job 都成功：任一份冒烟失败、取消或被跳过都判失败；Node 目标在 `plan.mjs` 的 `node` 输出为 true 时同样不许跳过（`scripts/ci/workflows.test.mjs` 逐种情况执行总检查的脚本核对）。
  Turbo 缓存命中时恢复的 `dist` 不含 `.dev.vars`（刻意不缓存），检查脚本会按 `.dev.vars.example` 临时补一份。
  `vite preview` 还读取 Cloudflare 插件写出的 `.wrangler/deploy/config.json`，因此它在 web 的 build `outputs` 中，缓存命中时一并恢复。
- `build` 随后跑 Worker 服务端预算 `pnpm check:worker-budget`（`scripts/check-worker-budget.mjs`，只在 `full` 跑，三个 Worker 合计约 30 秒）：
  用 `pnpm build` 的产物生成与上传相同的包（web 用 `dist/server/wrangler.json`，登录 Worker 与它是同一份代码，不另测，jobs 用 `dist/index.js`、分享卡渲染 Worker 用 `dist/worker/index.js`，后两者加 `--no-bundle`，
  都不从源码重新打包，构建缓存命中、没有插件生成文件的干净工作区也能跑），再用官方的 `wrangler check startup --worker`
  在执行机上的 workerd 里执行入口模块顶层代码并录 CPU 剖析（[命令说明](https://developers.cloudflare.com/workers/wrangler/commands/workers/#startup)，
  2026-12-18 按锁定的 wrangler 4.146 的 `--help` 与官方文档核对）。这个测量命令单独运行时，某个 Worker 在 `scripts/worker-budget.json` 写 `null` 表示只报告；本仓库不能这样提交，预算守卫 `scripts/check-worker-budget-debt.mjs` 拒绝 `null`。
  - **体积**（确定值，硬性阻断）：gzip 按部署日志 `Total Upload … / gzip` 的同一算法（其余模块在前、入口在最后拼接后整体压缩）算出，
    超过 `gzipKiB` 即失败；未压缩体积另按平台上限 64 MiB 检查（[Workers 限制](https://developers.cloudflare.com/workers/platform/limits/)：
    未压缩 64 MiB、启动 1 秒，没有压缩后上限，2026-12-18 核对）。上限按实测加约一成余量（2026-12-18 GitHub 执行机：
    web 4923 KiB → 5400 KiB，jobs 831 KiB → 950 KiB）。本项目 web 预算 4900 KiB，低于模板默认（2026-12-22 CI 实测 4819；当前值见 `scripts/worker-budget.json`；jobs 沿用 950；分享卡渲染 Worker 按实测 1231 KiB 加 100 定为 1350），只许减少、不许调高：包变大时先瘦身，瘦身后在同一 PR 调低预算；守卫是 `scripts/check-worker-budget-debt.mjs`，三个 Worker 都查：普通 `pnpm check` 只查引入上限（web 5400、jobs 950、分享卡渲染 Worker 1350，预算须为数值），本地先降后改回不会被它拦下；CI lint 作业的「Worker budget must not grow」步骤带 `--base` 对照合并目标提交上的预算，不得高于目标值，回涨在这一步拦住。
  - **启动耗时**（本机测量，只防严重退化）：同一个包测 3 次取最小值，每次的实测值都打在日志里供看趋势。
    同一包多次测量波动很大（关闭插件的生成项目 jobs 5 次 92–175 ms），贴着实测值设上限会偶发失败，
    所以 `startupMs` 以平台的 1 秒上限为准留一半安全余量，各 Worker 都是 500 ms；超过它说明顶层代码已接近会被平台拒绝部署的程度。
  - **默认导出有平台处理函数**：web、jobs、渲染 Worker 的上传包在本机 workerd 里加载，默认导出至少要有 fetch、scheduled、queue 等一个平台认的处理函数，否则失败（上传时 Cloudflare 以 10068 拒绝，dry-run 不报）。
  - **web 不含渲染引擎**：以构建来源为准，web 上传包各 JS 模块的 source map `sources` 里出现 satori、resvg、yoga、cf-workers-og、渲染 Worker 的实现文件或字体文件（含被内嵌成 JS 的字体，`?url` 地址引用除外）即失败，任何一个上传的 JS 模块缺少或损坏 source map 也算失败（只有纯转发与构建插件生成的虚拟模块可以没有）；另按模块名查独立的 WASM 与字体文件、按代码查引擎特有字符串（分享卡在独立的渲染 Worker 里生成，[分享卡片 §11.1](share-cards.md#111-渲染-worker)）。
  - 超限时输出最大的上传模块、按 source map 汇总的来源包（读构建目录里的 `.map`）与启动时自身耗时最多的脚本，
    并上传 `worker-startup-profiles` 剖析文件（拖进 Chrome DevTools 或 VS Code 看火焰图）。
    查谁变大了：在本分支与 main 上分别 `pnpm build && pnpm check:worker-budget --report`（通过预算也列出这些清单，不判失败），对比两份列表。
- `test-web-without-plugins` 跑 `pnpm check:without-plugins`（只在 `full` 跑，单测要装 Chromium，不要数据库）：临时改写 `template.config.ts` 去掉全部可选插件，跑 web 类型检查与单元测试，拦住依赖某个插件存在的核心测试。
  多语言打开时，再只编译默认语言，重跑覆盖 web 源码与测试的 `tsc -p tsconfig.json`，提前发现测试假设存在第二种语言的问题。
  结束后恢复配置并重新生成插件注册文件和文案。它原是 `test-web` 的最后一步，两步串行在慢机器上接近该 job 的 20 分钟上限
  （2026-12-24 CI 实测：web 测试 436–625 秒，这一步 193–370 秒，整个 job 最长约 17.5 分钟），互不依赖所以拆开并行。
- `build` 与 `test-packages` 用 Turbo 本地缓存（actions/cache，键含 OS、job、lockfile 与 sha）。
  缓存只在任务输入声明完整时安全：
  - 包内源码按字面相对路径引用包外文件时，必须进入该任务的 `inputs` 或根 `globalDependencies`；
    `scripts/check-turbo-inputs.mjs`（`pnpm check` 内，经其测试运行）会检查，动态拼出的路径仍需评审留意；
  - 影响行为的环境变量写进任务级 `env`/`passThroughEnv`（优先于全局）。Turbo 默认 strict env 模式，
    未声明的变量在任务进程里不存在。缺少连接串时，允许离线执行的 `vitest.config` 在 CI 会跳过集成测试。
    本地可能从 `.env.worktree` 或启用了 `devFallback` 的测试配置取得隔离库连接串，掩盖 CI 的透传遗漏。
    连接串统一经 `@xuanxue/db/test-database` 的 `resolveTestDatabase()` 解析并做隔离检查（检查脚本把该调用计为读取
    连接串、`CI` 与 `ALLOW_TEST_ON_DEV_DATABASE`）；CI 库名须匹配 `*_ci` / `*_ci_*`，且 `CI` 为真；
    同一检查脚本会核对默认 `vitest.config` 字面读取的 `process.env.X` / `readLocalEnv('X')` 已在 test 任务中声明；
    不经 turbo 传入的变量（如手动探针开关）在该行或上一行注明 `turbo-env-ignore`；
  - 依赖数据库的测试（db、auth、billing、credits、entitlements、storage、jobs、web）设 `cache: false`，
    并透传 `CI`、`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`、`MIGRATION_DATABASE_URL`；
    迁移由各包 globalSetup（`@xuanxue/db/test/global-setup`，带 advisory lock）完成，不需要额外排序；
  - 任务生成、且后续步骤会读取的文件必须写进该任务的 `outputs`，否则缓存命中时只回放日志、文件缺失。
    例：web `typecheck` 生成 `.content-collections/generated`、`src/routeTree.gen.ts`、`src/paraglide`，
    `build` 也生成内容集合，二者都已声明。
- Playwright 浏览器统一用 `.github/actions/install-chromium`（只装 shell，缓存键含 Playwright 版本，apt 带超时），不直接 `playwright install --with-deps`。
  macOS 自建执行机上只安装浏览器到本机目录，跳过 GitHub 缓存与 apt 步骤。
  安装前它会停止并屏蔽 apt-daily / unattended-upgrades，最多等待 5 分钟让 dpkg/apt 锁释放。

## 4. 并发

- 每个 PR 触发的 workflow 都设 `concurrency`，PR 上 `cancel-in-progress: true`：同分支新推送（或打标签）自动取消旧运行。
- main push 与发布调用不得被取消：按 SHA 或 `run_id` 分组，`cancel-in-progress` 只在 `pull_request` 时为真。
  被取消的 main CI 没有成功结论，该 SHA 过不了常规发布（`live` 阶段的生产发布要求成功 CI；紧急修复只能手动触发 `deploy-production` 并填写原因来绕过 CI）。
- 固定分组且不取消时，GitHub 默认每组只保留**一个**排队中的 run，较早排队的会被较新的替换（状态为 cancelled）。
  部署（`deploy-staging`、`deploy-production`）因此加 `queue: max`：排队的 run 按先来后到逐个执行（最多 100 个），
  连续合并或连推两个 `v*` tag 时每个提交都部署，staging 的成功记录不会丢（生产发布要求该 SHA 有成功的 staging 部署）。
  `queue: max` 不能与 `cancel-in-progress: true` 同用；actionlint 1.7.12 还不认识这个键，`.github/actionlint.yaml` 对这几个文件忽略该条。
  `scripts/ci/workflows.test.mjs` 检查部署 workflow 带着它。
- 每次触发都要跑完的本项目 `nightly.yml`（每周定时与同步模板后各一次）同样加 `queue: max`，由 `scripts/check-nightly.mjs` 守着；
  `backup-production` 保持默认：排队中的旧运行被新运行替换正合适（只需要最新一次）。
  见 [GitHub 并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)（2026-12-08 核对）。

## 5. 自托管镜像

- 只构建与发布 **linux/amd64**（2026-11 起；无异构部署需求）。`init-server.py` 拒绝 arm64 主机；
  本机 Apple Silicon 仍可构建 arm64 镜像做开发测试，但发布只读取 `policy.architectures`。
- 三个 Selfhost workflow 的 PR 与 main push 用同一份路径表（YAML 锚点），只在改到自建部署相关文件时运行；
  打 `template-v*` 标签（标签推送不看路径）与手动触发总是运行，所以每个模板版本都在发版提交上跑过一遍。
- `Selfhost images` 与 `Selfhost disabled features`（后者只有模板仓库有，生成器会删掉）在 PR 上只随合并前整套检查运行，与 CI 的「可以合并」规则相同（§2）：
  打这个标签（且改动命中路径表）时跑，之后同一 PR 的每次推送都带着标签，继续跑；没有该标签的推送里 job 被 `if` 跳过（显示为 skipped，不计分钟）；
  其他标签的事件同样跳过，并按 `run_id` 单独分组，不取消正在跑的运行。main push 按路径、标签与手动触发不受影响。
  所以 PR 上镜像或功能裁剪坏了，最晚在打标签时发现；`Selfhost deployment gates`（只读 `deploy/selfhost/**`，约 1 分钟）仍按路径在每次推送上跑。
  - `Selfhost images`：selfhost 材料、本 workflow、依赖清单（决定 `pnpm deploy --prod` 闭包与原生 sharp）、initdb、镜像内的 Node 构建入口与插件生成、`template.config.ts`；
    应用源码本身由 CI 的 `node-build` 覆盖（§2：PR 上随这张路径表，main push 一律跑）。发布调用（`selfhost-publish.yml` 经 `workflow_call`）总是构建。
  - `Selfhost disabled features`（模板专用）：模板配置、`packages/config`、生成器及其导入的脚本、该测试自身与浏览器夹具、selfhost 材料、
    用到的共用步骤（`setup-workspace`、`install-chromium`）、锁文件与依赖清单。
  - `Selfhost deployment gates`：`deploy/selfhost/**` 与本 workflow（测试只读这个目录）。
  - `scripts/ci/workflows.test.mjs` 核对路径表覆盖这些任务直接读取的文件：生成器与验收脚本的 import 闭包、用到的本地 action 及其嵌套引用、
    模板开关与依赖清单，且纯文档改动不触发。增减任务读取的文件时同步路径表与该测试。
- 发版后标签运行失败时，按发版闸门处理：修复并发补丁版本，衍生项目先不要同步该版本。
- 用 runner 自带 dockerd 的默认 driver；实测 `type=gha` 层缓存反而更慢，不要加回。
- PR 与 main 只上传证据 JSON；镜像 tar 只在发布调用时上传。

## 6. e2e 配置一览

配置文件都在 `apps/web/`。默认配置 `playwright.config.ts` 的 `testIgnore` 排除下表其他配置负责的用例；
新增独立配置时同步本表，并写明它在 PR CI、nightly 还是按需运行。没有任何配置会跑的用例文件由 `scripts/check-playwright-local.mjs`（`pnpm check`）报出。
除默认配置（预发、生产）和 `playwright.stripe.config.ts`（预发）外，设了 `STAGING_URL` 或 `PRODUCTION_URL` 时配置必须在加载时报错，由同一个检查守着。

| 配置 | PR CI | nightly | 其他 |
| --- | --- | --- | --- |
| `playwright.config.ts`（默认，离线） | 否 | `e2e (full-1)`、`e2e (full-2)` 两片全量；`e2e-multi-tenant` 开启多空间后跑 workspace、app-shell、account-switch | `staging` project 在 `deploy-staging`，`production` project 在 `deploy-production`（`v*` tag） |
| `playwright.smoke.config.ts` | `e2e-smoke`，分 `smoke-1`、`smoke-2` 两份并行（§3） | 否 | 本地 `pnpm --filter @xuanxue/web test:e2e:smoke` 一次跑完两份 |
| `playwright.subject-chat.config.ts` | 否 | `e2e (subject-chat)` | — |
| `playwright.disconnect.config.ts` | 否 | `e2e (chat-disconnect)` | 改对话流式输出、断连或 hold 回收时本地先跑 |
| `playwright.agents.config.ts` | 否 | 本项目未启用 agents 插件，不跑；启用时在 `e2e` 矩阵加一个套件 | 改 agents 插件或升级其 SDK 时本地先跑 |
| `playwright.two-factor.config.ts` | 否 | `e2e (two-factor)` | 改登录页、两步验证或升级 Better Auth 时本地先跑 |
| `playwright.unlock-return.config.ts` | 否（最关键的四条在 `e2e-smoke`） | `e2e (unlock-return)` | 改解锁卡、登录 / 付款回跳、返回恢复、排盘表单的资料记忆或工具页按返回键的核对时本地先跑 |
| `playwright.token-address.config.ts` | 否（最关键的两条在 `e2e-smoke`） | `e2e (token-address)` | 改 `features/analytics/` 的统计脚本、守门代码、来源策略或 `route-path.ts` 时本地先跑 |
| `playwright.db-hang.config.ts` | 否 | `e2e (db-hang)` | 数据库挂起时首页与 `/pricing` 整页快速返回；改根布局加载器、公开页取数或会话读取时本地先跑 |
| `playwright.selfhost.config.ts` | `Selfhost disabled features`（按路径触发） | 否 | main push 全量 |
| `playwright.pvuv.config.ts` | 否 | `e2e (pvuv)`（另有 `pvuv-fjs-check` 哈希巡检） | 按需，时机见下 |
| `playwright.touch-targets.config.ts` | 否 | 否 | 按需截图，时机见下 |
| `playwright.stripe.config.ts`（`e2e-live/`） | 否 | 否 | 需要真实 Stripe 测试凭据与 `stripe listen`，时机见下 |

- nightly 的本地端到端每个套件一个 job（`e2e` 矩阵），各自的上限、报告与失败处理见 §8。
- 「带令牌的地址不进第三方统计，也不作为来源」拆成两处：重置密码页水合前离开、普通页刷新后水合前后退到分享页两条在合并前冒烟（`token-address-smoke.spec.ts`），其余在夜间的 `e2e (token-address)`（`token-address.spec.ts`，公共步骤在 `e2e/token-address/page.ts`）。改守门代码或 `route-path.ts` 的 `isTokenAddress` 时，本地把两份都跑一遍。
- 线上只读用例（`e2e/production/`）的统计上报没有出口：脚本照常加载，上报只记录不发出，统计主机另解析到本机无效端口（`e2e/stats-outlet.ts`，生产项目统一配置）。Cloudflare 往站点自己的 `/cdn-cgi/rum`、`/cdn-cgi/rum/` 上报也一样。离页上报不发出、读不到正文的上报判失败，由合并前冒烟的 `stats-outlet.spec.ts` 守着。

按需配置不进 CI，下列改动在本地运行并在 PR 描述写明结果：

- **pvuv**：改 pvuv 接入、CSP 或统计脚本时（命令与完整时机见 [pvuv f.js 巡检](runbooks/pvuv-fjs.md)）。
- **touch-targets**：改触控尺寸、共享 UI 组件布局或触控规则时（[设计规范](design-system.md)「触控目标」）。
- **stripe**：改支付 Provider、结账、Webhook 或订阅变更逻辑时；发版前必须跑（[支付联通](runbooks/p2-payment-integration.md)「Stripe 首付自动化用例」）。


## 7. 新增或修改 workflow 的检查清单

- 有 `pull_request` 触发时：需要路径过滤吗？过滤后 main 是否仍有覆盖（路径过滤的 workflow 在发版标签上必跑）？
  超过几分钟的重任务是否只随「可以合并」标签跑（写法照 §5 的两个 Selfhost workflow，标签字面量由 `workflows.test.mjs` 核对）？
- 新 job 属于快检查还是只在 `full` 跑；`tested` 与 `result` 的 `needs` 已同步。
- 设置了正确的 `concurrency`（PR 取消、main 不取消）。
- 是否引入新的串行长步骤？超过 2 分钟的步骤先考虑并行或缓存。
- 不在公开仓库使用 `self-hosted` 或 `pull_request_target`（`scripts/ci/workflows.test.mjs` 检查；本项目不注册自建执行机，模板的 Mac 端到端只用于模板发版）；部署与发布类固定分组加 `queue: max`（§4）。
- 生产与预发发布（`deploy-production.yml`、`deploy-staging.yml`）的线上版本核对：jobs、分享卡渲染 Worker、登录 Worker、web 四步部署的 `WRANGLER_OUTPUT_FILE_PATH` 与 `Verify active Worker versions` 的命令都是固定写法（预发只把健康地址换成 `$STAGING_URL`），与 `scripts/ci/workflows.test.mjs` 里的约定常量逐字一致；核对步骤在健康检查之后、冒烟之前无条件运行（不带 `if`、不 `continue-on-error`）。改写法时同时改这两处。核对脚本自己拒绝重复参数和多个 Worker 指向同一文件。两者都在数据库迁移和任何部署之前（生产还在构建之前）运行 `Check share renderer protocol`（`scripts/deploy/check-share-render-protocol.mjs`），目标提交与线上渲染 Worker 的请求协议版本不同或无法确认即停；首次上线放行，目标没有渲染应用时跳过。
- 合并后核对 main 的 CI、staging 部署与发布流水线结论。

## 8. Nightly

`nightly.yml` 本项目每周日 UTC 19:00（北京时间周一 03:00）在 main 上运行，另在同步模板合并进 main（改动 `.template-base.json`）后跑一次（为省 Actions 用量，模板默认每天），失败或超时取消都由 `notify-failure` 开或更新 `nightly-failure` issue。
频率由仓库变量 `NIGHTLY_FREQUENCY=weekly` 决定（模板 0.17.0 起 workflow 里两条 cron 都在，各 job 的 `if` 按 `github.event.schedule` 选一条，另一条触发的运行全部 job 跳过）；变量没设时变回每天一次。
失败后只重跑失败项：在原运行上「Re-run failed jobs」或 `gh run rerun <run-id> --failed`；修复合并后要在新提交上验证时手动触发，`jobs` 填逗号分隔的 job 名，如 `gh workflow run nightly.yml -f jobs=e2e,pvuv-fjs-check`，默认 `all`。
结构由 `scripts/check-nightly.mjs`（`pnpm check` 内）守住：每个 job 都有 `timeout-minutes`；本地端到端每个套件一个
job（`e2e` 矩阵），不在一个 job 里串跑多个套件；跑 Playwright 的步骤有自己的 `timeout-minutes`、命令带
`--global-timeout`，逐个矩阵项（按列表项读取，不依赖键的顺序）与步骤核对 job 和步骤实际使用的上限（写死的数字或矩阵值），要求 `0 < Playwright < 测试步骤 < job`，留出收尾与上传时间；跑 Playwright 的 job 必须有上传报告与 trace 的步骤，
且用 `failure() || cancelled()`；`notify-failure` 的 `needs` 包含全部 job；全量分片（`full-<编号>`）每片都带 `--shard=<编号>/<片数>`，分母一致且等于矩阵里的片数，编号 1 到片数各恰好一次。

| job | 内容 | job / 测试步骤 / Playwright 上限（分钟） | 依据 |
|---|---|---|---|
| `e2e (full-1)`、`e2e (full-2)` | 生产构建 + 默认配置全部离线端到端，`--shard=1/2`、`2/2` 按文件分两片在两台机器上并行 | 各 90 / 75 / 72 | 2026-12 共约 590 条，一台机器串跑 53–72 分钟（12-11 52.9、12-13 55.8 / 58.6 / 69.5 分钟），12-12、12-14 两次在 72 分钟上限处只跑完约 390 条；按 12-14 的慢速估算两片各约 50–54 分钟；另有构建约 3 分钟 |
| `e2e (subject-chat)` | 嵌入式对话配置 | 20 / 13 / 12 | 2026-12-03 实测用例约 3 分钟，不含安装与准备 |
| `e2e (chat-disconnect)` | 对话断连与 hold 回收配置 | 20 / 13 / 12 | 模板 0.14 新增，本地实测约 2 分钟；首次 CI 实测后收紧 |
| `e2e (pvuv)` | pvuv 配置（下载真实 f.js） | 30 / 22 / 20 | 还没有 CI 完整实测（拆分前一开始就撞上旧的 45 分钟上限）；首次拆分后按实测收紧 |
| `e2e (token-address)` | 带令牌的地址不进第三方统计、不作为来源，离开后的页面照常统计 | 15 / 11 / 10 | 2026-12-24 首次 CI 实测：整个 job 6 分 51 秒，其中 22 条用例 6.0 分钟 |
| `e2e (unlock-return)` | 点解锁去登录 / 付款再回来的完整用例；排盘表单按账号记住资料；工具页退出后按返回键 | 20 / 13 / 12 | 2026-12-23 新增，按本地实测暂定；首次 CI 实测后收紧 |
| `e2e-multi-tenant` | 多空间配置（衍生项目未开启时跳过） | 30 / 22 / 20 | 沿用 |
| `create-project-verify` | 生成器验证（衍生项目跳过） | 60 | 沿用 |
| `pvuv-fjs-check` | f.js 巡检 | 5 | 沿用 |

上限按实测的 1.5 倍左右取整。继承默认配置的夜间套件，开发服务器冷启动的等待上限统一在 `playwright.config.ts` 的 `webServer.timeout`（240 秒；独立的 Stripe 联通配置仍为 120 秒，未先构建的套件实测 76–120 秒以上）。某个套件实测接近上限时，先查慢在哪里（准备步骤、单条用例），再决定拆分或调整，
调整时同步改这张表。单条多步骤用例（注册、验证邮箱、开启后台配置等）在开发服务器上容易超过默认 30 秒，
在用例里用 `test.setTimeout` 显式给上限并写明原因，不加 retry。
