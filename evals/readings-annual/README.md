# 年度详批评测套件 `readings-annual`

`pnpm eval:prompts --suite readings-annual`：东方站 2027 年度详批 `annual-east`（OpenSpec `annual-report-2027`
design 决策 2、3，tasks 2.2）。契约见 `docs/06-ai.md`「提示词版本与评测」。

独立套件的理由同 `readings-east-en`：已有套件的版本锁与门槛按各自样本集计算，新组合另起套件。
被评正文转换（`createPrepareOutput`，同线上 guard，不改写月份）、生成模型与单价复用 `readings`。逐月结构检查与线上结算前的验收共用 `annual-months.ts`。

| 文件 | 内容 |
|---|---|
| `prompts.ts` | 候选 `readings-annual@v2` → `annual-east.v2`（数据档 `annual-east.2`）；`readings-annual@v1` → `annual-east.v1`（线上代码默认，保留对照）；五种语言，消息与线上 `readingMessages` 逐字相同 |
| `checks.ts` | `readings` 的全部检查（逐年两项不适用）+ `monthStructure`（与线上结算前验收相同：逐月章恰好十二个小节、标题与数据逐字相同、每节有正文）+ `monthConsistency`（正文月份与干支配对、旁注汉字、本年以外的干支月；只在评测里拦，线上只记 warn）+ `monthOutlook`（顺畅月、谨慎月两行只列带对应 outlook 标记的月份，各两到三个）+ `monthSentences`（warn，每节三到五句）+ r2 复核汇总的四项（`annual-text.ts`，与线上生成后的 warn 日志 `readings.annual_text_issues` 共用，按复算数据核对，v1、v2 同一把尺）：`monthBranchTenGod`（warn，逐月写出地支本气十神）、`candidateWord`（正文不写「候选 / candidate」）、en `mainHiddenStem`（「main hidden stem」后的干须是所说地支的本气）、zh `elementBalance`（warn，偏旺 / 偏少的五行与本命占比一致）；ja 加假名比例、简体字形、中文繁体 / 旧字形（`traditionalGlyphs`，warn：日本专名如慶應義塾合法）、天中殺只写在 `tenchusatsu.months` 的小节（`tenchusatsuMonths`）、术语表；ko 加括注汉字（`hanjaGloss`，只允许提示词对照表与用语表里的字）；en 加文字比例、`hanRuns`（warn）、声明表述 |
| `rubric.ts` | `r1-annual.1`：维度同 `readings` r1，写明年度报告的核对口径；供 Claude 子对话复核用 |
| `gates.ts` | 版本、样本覆盖 ≥ 6、硬性检查 100%、P95 输出 token 与时长；`claude-review` / `user-review` 始终 incomplete |
| `samples.json` | 6 个虚构样本：首页样例命盘（1990-05-15 10:30 台北 男）五种语言各一份（标签 `sample-report`），繁中不知道时辰一份（`no-hour`）；`data` 为服务端复算结果 |
| `annual.test.ts` | 离线单测（`pnpm test:evals`） |

## 上线流程

1. 真实生成（不开评委，预算 ≤ 3 USD；密钥取自根目录 `.env.local` 或 `apps/web/.dev.vars`，不打印）：

   ```sh
   EVIDENCE_DIR=<私有证据目录> pnpm eval:prompts --suite readings-annual --live --budget-usd 3 --no-judge
   # 只生成示例报告用的五份
   EVIDENCE_DIR=<私有证据目录> pnpm eval:prompts --suite readings-annual --live --budget-usd 3 --no-judge --tag sample-report
   ```

2. 协调者另开 Claude 子对话按 `rubric.ts` 逐样本复核，结论写入私有证据目录。出示例报告时 `monthSentences`、`monthBranchTenGod` 的 warn 也算必须改的项。
   对照 v1：加 `--prompt readings-annual@v1`（同一组检查）。
3. 复核与使用者审阅通过后，经 Admin MCP 打开 `readings.annual-east.enabled`（代码默认关闭）；关掉即回滚。
4. 换提示词版本：经 Admin MCP 把 `readings.annual-east.promptVersion` 设为 `annual-east.v2`（代码默认空即 v1）；清空即回到 v1。

```sh
pnpm test:evals
```
