# pvuv f.js 变化后的核对

pvuv.ai 的统计脚本 `https://www.pvuv.ai/f.js` 是远程脚本，随时可能更新。公开页上它的上报都经过
传输闸与改写函数（`apps/web/src/features/site/pvuv-transport.ts`、`pvuv-rewrite.ts`），
这两处是按某一版 f.js 的行为写的。
`scripts/check-pvuv-fjs.mjs` 固定了已复核版本的 SHA-256，nightly 的 `pvuv-fjs-check` job 每晚核对，
任何变化都会失败，并由 `notify-failure` 开或更新 `nightly-failure` issue。

脚本只读下载公开的 f.js，不需要凭据，也不向 `in.pvuv.ai` 发送请求。本地运行：`node scripts/check-pvuv-fjs.mjs`（需要网络）。
离线用例 `scripts/check-pvuv-fjs.test.mjs` 在 `pnpm check` 中运行。

## 报警含义

脚本的退出码区分原因：nightly 的 `pvuv-fjs-check` job 据此输出 `reason`，`notify-failure` 在 `nightly-failure` issue 里写明
`pvuv-fjs-check（reason=…）` 与对应的处理方式。

| 退出码 / reason | 输出 | 含义 |
|---|---|---|
| 1 / `changed` | `pvuv f.js 已变化：SHA-256 …` | 线上 f.js 与已复核版本的字节不同。可能只是重新压缩，也可能改了字段或传输方式，须按下面「收到报警后」人工复核后才能更新哈希。后面附带的「辅助检查」结果只供参考：未发现问题也要复核。 |
| 1 / `changed` | `pvuv f.js 的传输方式与传输闸的假设不一致` | 哈希没变却报这一条，说明辅助检查的规则本身被改坏了，先查脚本的改动。 |
| 2 / `download` | `下载 … 失败，重试后仍失败：HTTP …` 或 `超时` | 下载失败已自动重试一次（间隔 5 秒），仍失败才报警；不代表 f.js 内容变化。多为 pvuv 服务或网络问题：手动重跑一次 nightly（`workflow_dispatch`）；持续失败时到 pvuv 确认脚本地址是否变更。 |
| 3 / `error` | `pvuv f.js 巡检脚本异常：…` | 脚本自身出错（不是下载或内容问题），按日志中的堆栈修脚本。 |

巡检只负责报警。哈希变化期间公开页的保护不受影响：传输闸对不认识的传输方式和字段失败关闭，最坏情况是统计数据变少。
本地丢弃计数在页面的 `window.__pvuvDropped`（requests / events / fields），排查统计变少时可以在浏览器控制台查看。

## 模板与 xuanxue-saas 各有一份固定哈希

模板（`xuanxue`）与 xuanxue-saas 各有一份 `scripts/check-pvuv-fjs.mjs`，固定同一个哈希。pvuv 更新 f.js 时两边的 nightly 都会报警。

1. **先在 xuanxue-saas 核对。** 它有线上流量和生产数据：部署前后可以对照 pvuv 后台的访问量，
   以及线上页面的 `window.__pvuvDropped`，确认改写后统计没有异常减少。按下面「收到报警后」完成核对，合并 xuanxue-saas 的 PR。
2. **模板跟着更新。** 在模板开一个 PR：`PVUV_FJS_SHA256` 改为同一个哈希值，注释写同样的复核日期与字节数；
   如果 xuanxue-saas 的 PR 改了 `FORBIDDEN` 规则、`PVUV_KNOWN_FIELDS`、`PVUV_URL_FIELDS` 或传输闸，模板做同样的改动（两边的 `pvuv-rewrite.ts`、`pvuv-transport.ts` 保持相同）。
   模板 PR 描述引用 xuanxue-saas 的 PR，并在 xuanxue-saas 的 PR 上留言回链模板 PR。模板这边仍要跑一次下面的 e2e。
3. 其他衍生项目通过 template-sync 取得新哈希；在同步之前它们的 nightly 也会报警，可以照第 2 步先单独更新。

只在模板这边收到报警、xuanxue-saas 没有报警时，先确认两边的固定哈希是否相同（`git log -p -- scripts/check-pvuv-fjs.mjs`），不要只改一边。

## 收到报警后

1. 下载新旧两版并格式化（只读，不向 in.pvuv.ai 发送任何请求）：

   ```sh
   mkdir -p "$TMPDIR/pvuv-fjs" && cd "$TMPDIR/pvuv-fjs"
   curl -s https://www.pvuv.ai/f.js -o new.js
   shasum -a 256 new.js                                   # 与报警中的新哈希一致
   git -C <仓库> log -p -- scripts/check-pvuv-fjs.mjs      # 找到上一版的哈希与日期，旧版本以本地留存或上次复核记录为准
   npx --yes prettier@3.3.3 --parser babel new.js > new.pretty.js
   ```

   旧版本如果没有留存，就直接通读新版本里与下面几项有关的代码。

2. 逐项核对：
   - **传输方式**：发送仍只用全局 `fetch(api + "/in", { body: JSON 字符串 })` 与 `navigator.sendBeacon(api + "/in", JSON 字符串)`。
     出现 XHR、图片、iframe、WebSocket、`fetchLater`、新的上报路径等，要先在传输闸里处理，再更新哈希。
   - **事件字段**：`w()` 构造的顶层字段与 `PVUV_KNOWN_FIELDS` 一致；新字段默认会被改写函数删除，需要保留时加进白名单，
     并确认它不含地址。
   - **地址相关的读取**：`location.href`、`location.search`、`location.hash`、`document.referrer`、`a.href` 等的用处。
     新出现的地址字段要加进 `PVUV_URL_FIELDS`（或项目绑定的 `urlFields`），只含路径的字段按 `p.form` 的方式处理。
   - **排除与 SPA 行为**：`data-exclude` 的匹配规则、`pushState` / `replaceState` 的处理、referrer 的记法有没有变。
   - **加载位置**：是否新增需要的 `data-*` 属性或改变 `currentScript` 的读取。
3. 有行为变化时先改代码与测试，跑 `pnpm --filter @xuanxue/web exec playwright test e2e/pvuv-privacy.spec.ts`
   （加载真实 f.js，断言上报正文不含假令牌）。
4. 确认无误后更新哈希：把 `scripts/check-pvuv-fjs.mjs` 的 `PVUV_FJS_SHA256` 改为新值，注释里写复核日期与字节数，
   在 PR 描述中写明核对了哪几项、结论是什么。`node scripts/check-pvuv-fjs.mjs` 通过后合并。

## 模板 pvuv 接入（未启用）

模板 0.12.0 带来了 `apps/web/src/features/analytics/pvuv*.ts`、`apps/web/e2e/pvuv.spec.ts` 与 `playwright.pvuv.config.ts`，
本项目尚未启用（`PVUV_SITE` / `PVUV_SITES` 未配置），线上仍由 `features/site/pvuv*.ts` 加载 f.js。
`scripts/check-pvuv-fjs.mjs` 取模板版本，它只下载 f.js 比对固定哈希，对两套实现同样有效；报错文字里的 `features/analytics`
路径在迁移到模板实现之前指向未使用的目录，以本文的 `features/site` 为准。迁移到模板实现另开 PR（模板升级说明 0.12.0「可选动作」2）。
