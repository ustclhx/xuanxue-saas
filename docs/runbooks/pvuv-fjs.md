# pvuv f.js 变化后的核对

pvuv.ai 的统计脚本 `https://www.pvuv.ai/f.js` 是远程脚本，随时可能更新。公开页上它的上报都经过
传输闸与改写函数（`apps/web/src/features/site/pvuv-transport.ts`、`pvuv-rewrite.ts`），
这两处是按某一版 f.js 的行为写的。`scripts/check-pvuv-fjs.mjs` 固定了已复核版本的 SHA-256，
nightly 的 `pvuv-fjs-check` job 每晚核对，任何变化都会失败，并由 `notify-failure` 开或更新 `nightly-failure` issue。

## 收到报警后

1. 下载新旧两版并格式化（只读，不向 in.pvuv.ai 发送任何请求）：

   ```sh
   mkdir -p "$TMPDIR/pvuv-fjs" && cd "$TMPDIR/pvuv-fjs"
   curl -s https://www.pvuv.ai/f.js -o new.js
   git -C <仓库> log -p -- scripts/check-pvuv-fjs.mjs   # 找到上一版的哈希与日期，旧版本以本地留存或上次复核记录为准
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

## 其他

- 巡检只负责报警。哈希变化期间公开页的保护不受影响：传输闸对不认识的传输方式和字段失败关闭，最坏情况是统计数据变少。
- 本地丢弃计数在页面的 `window.__pvuvDropped`（requests / events / fields），排查统计变少时可以在浏览器控制台查看。
