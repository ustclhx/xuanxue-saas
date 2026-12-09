# 西方站年度详批评测套件 `readings-annual-west`

`pnpm eval:prompts --suite readings-annual-west`：西方站 2027 年运详批 `annual-west`（OpenSpec `annual-report-2027`
design 决策 7，tasks 7.2）。契约见 `docs/06-ai.md`「提示词版本与评测」。

独立套件的理由同 `readings-annual`：已有套件的版本锁与门槛按各自样本集计算，新组合另起套件。
被评正文转换（`createPrepareOutput`，同线上 guard：个人年数按数据兜底）、生成模型与单价复用 `readings`。逐月结构检查与线上结算前的验收共用 `annual-months.ts` 的 `westMonthStructure`。

| 文件 | 内容 |
|---|---|
| `prompts.ts` | 候选 `readings-annual-west@v2` → `annual-west.v2`（数据档 annual-west.2）；`readings-annual-west@v1` → `annual-west.v1`（线上代码默认，保留对照）；消息与线上 `readingMessages` 逐字相同 |
| `checks.ts` | `readings` 的通用检查（逐年两项、就医提示不适用）+ `monthStructure`（与线上结算前验收相同）+ `personalNumbers`（正文个人月、个人年数与数据一致，主数不写成数字根；与线上 warn 日志同一函数 `westMonthPairs`）+ `monthOutlook`（顺畅月、谨慎月两行只列带对应标记的月份，各两到三个）+ `transits`（行星星座、宫位与数据一致，只有生日时不写宫位）+ `retrogradeWindows`（逐月章开头按顺序写到每个水逆窗口的起止、星座与宫位）+ `westOnly`（不混入八字、紫微等东方体系）+ `wording`（声明三类表述、禁用 AI / 娱乐 / 保证）+ west-samples-r1 复核汇总的检查（`annual-west-text.ts`，与线上生成后 warn 日志共用）：`masterNumbers`（个人年、个人月数本身不写成根数：「Personal Year 4」「año personal 22/4」「Personal Month 11/2」，其他数字短语不算）、`retrogradeEnds`（warn，水逆语境里提到水逆起点的句子也写到终点，不写「21-day Mercury retrograde」）、`houseSpan`（warn，一段星座跨两宫以上时写全；只认宫位语境的数字与序数词）、`monthSentences`（warn，每节三到五句、不用分号；「p. ej.」等缩写不算句末） |
| `rubric.ts` | `r1-annual-west.1`：维度同 `readings` r1，写明年运报告的核对口径；供 Claude 子对话复核用 |
| `gates.ts` | 版本、样本覆盖 ≥ 4、硬性检查 100%、P95 输出 token 与时长；`claude-review` / `user-review` 始终 incomplete |
| `samples.json` | 4 个虚构样本：西方站样例生日 1990-05-15 10:30 里斯本的 en、es（标签 `sample-report`），同一生日只给日期的 en、es（`birthday-only`）；`data` 为服务端复算结果 |
| `annual-west.test.ts` | 离线单测（`pnpm test:evals`） |

## v1 与 v2

v2 由 west-samples-r1 复核汇总而来：数据给出个人数的照抄写法（`name`、主数的 `rootName`）、每月水逆行连同所属水逆的完整起止、
水逆窗口 `window` 与经过的全部宫位；提示词规定主数写法、水逆写全起止、跨宫全列、逐月四要素与不用分号。
代码默认仍为 v1，复核通过后经 Admin MCP 把 `readings.annual-west.promptVersion` 设为 `annual-west.v2`；清空即回到 v1。
对照运行：`--prompt readings-annual-west@v1` 与默认候选用同一组检查。

## 上线流程

1. 真实生成（不开评委；密钥取自根目录 `.env.local` 或 `apps/web/.dev.vars`，不打印）：

   ```sh
   EVIDENCE_DIR=<私有证据目录> pnpm eval:prompts --suite readings-annual-west --live --budget-usd 1 --no-judge
   # 只生成示例报告用的两份
   EVIDENCE_DIR=<私有证据目录> pnpm eval:prompts --suite readings-annual-west --live --budget-usd 1 --no-judge --tag sample-report
   ```

2. 协调者另开 Claude 子对话按 `rubric.ts` 逐样本复核，结论写入私有证据目录。
3. 复核与使用者审阅通过后，经 Admin MCP 打开 `readings.annual-west.enabled`（代码默认关闭）；关掉即回滚。

```sh
pnpm test:evals
```
