# Tasks

> **执行约定**
> - **派活**：子对话一律用 `orca orchestration worker-start` 开。每个任务一个工作区、一个合并请求，审查由 Codex（gpt-6.2-sol）做，最多两轮。
> - **无数据库迁移**。不新增 npm 依赖。
> - **共享文件**：见 design.md「并行与共享文件」。界面文字合并前交 Gemini 4 Neon 复审。
> - **证据**：生成原文、复核记录、截图写入 `EVIDENCE_DIR`，合并请求只引用。

## 1. 方案与设计稿

- [x] 1.1 【主控】OpenSpec 方案（本 change）合并；设计稿登记到 `docs/design/prototypes/annual-2027-entry/`
  - #395 合并

## 2. 第一批 · 十二流月与 `annual-east`

- [x] 2.1 `packages/bazi/src/monthly.ts`：`monthlyOutlook`、`yearMonths`，合冲判定抽成与 `annual.ts` 共用。验证：vitest 覆盖 spec 场景（2027 月序、节的时刻、与流年关系、无时辰），并用 `lunar-javascript` 抽样比对月干支
- [x] 2.2 `READING_KINDS` 加 `annual-east`、`annual-west`；运行时设置默认值（enabled=false、credits=10）与模型沿用；`ANNUAL_REPORT_YEAR` 常量模块；`annual-east` 的复算与 5 种语言 v1 提示词；在确定性检查里加月份与干支一致性。验证：catalog / settings / prompt 测试、`pnpm typecheck`
- [x] 2.3 后台详批设置表单显示两种新详批（沿用现有表单）；流年页可用性由服务端给出，支持回退。验证：单测覆盖开关关闭时回退
- [x] 2.4 【主控】以真实模型生成 5 种语言示例报告（≤ 3 USD），另开 Claude 子对话按评分标准复核，通过后存入 `apps/web/src/features/readings/annual-samples/annual-east.<locale>.ts`（`export default` 一个 Markdown 字符串）。不过就改提示词重跑
- [x] 2.5 按 r2 示例复核建议出 `annual-east.v2`（五种语言）：服务端补「高于 / 低于平均的五行」与年支、月支本气十神，能机械判断的写成评测检查并在生成后记 warn 日志（不改写、不拒绝）；保留 v1，代码默认仍为 v1，由运行时设置 `readings.annual-east.promptVersion` 切换。验证：vitest、评测离线测试，v2 真实生成五种语言至少两轮（≤ 1 USD）

## 3. 第一批 · 流年页

- [x] 3.1 免费区：紫微流年命宫与四化块、关键月预告（依赖 2.1）
- [x] 3.2 日语页 `/ja/年間運勢`：路由、copy、工具目录、站点地图、`llms.txt`、hreflang
- [x] 3.3 五种语言标题、H1、描述按 design 决策 4 调整
- [x] 3.4 12 个 2027 生肖页与繁中太岁页加导流段
- [x] 3.5 解锁卡改挂 `annual-east`，并加「查看完整示例报告」（依赖 2.2、2.4）

## 4. 第一批 · 东方站首页色带

- [x] 4.1 按设计稿实现色带、首屏跳转、季节位让位、`ANNUAL_REPORT_LOCALES`。验证：单测覆盖窗口内外、语言不在列表、`yearMonths` 渲染；日语页上线后补 `ja`（日语首页色带）
- [x] 4.2 预发按设计规格第 6 节截图（东方站部分，含 768 宽、焦点环、窗口外一张），发给设计师验收；通过后才发生产
  - 设计师 12-09 验收通过（本地生产构建截图，与预发同一份代码）
- [x] 4.3 设计师 12-09 验收后的跟进：说明句去掉「逐月」（韩、日的年份由数据算出）、韩文首屏大标题、工具区副标题与工具卡说明按词断行、日文色带两栏各 6 份给月份留间隔、页脚版权符号改用拉丁字体。验证：单测、本地生产构建截图（`band-followup/`）

## 5. 第一批 · 分类页脚

- [x] 5.1 两站分类页脚、`footerLinksMax` 改为 25、文档与单测。验证：`check-links` 与 `check-tool-links` 零失败，没有 `footer-links` 警告
- [x] 5.2 预发截图（两站，桌面和手机，深浅色）随 4.2 一起交设计师
  - 随 4.2 验收通过

## 6. 第一批上线

- [x] 6.1 【主控】预发核对（流年页 5 语、示例报告、色带、页脚），Admin MCP 打开 `annual-east`，发生产，核实线上，回报 saas总管（附各语言示例报告）
  - v0.1.77 上线并核实，回报 saas总管

## 7. 第二批 · 西方站

- [x] 7.1 `packages/astro`：`yearTransits(chart, year)`。验证：与 Swiss Ephemeris 停滞夹具、同一引擎逐日结果、公开星历进座日期交叉核对
- [x] 7.2 `annual-west` 复算与 en / es v1 提示词、结算前结构检查、`readings-annual-west` 评测套件（默认关闭、10 积分）
- [x] 7.2b 【主控】`annual-west` 以真实模型生成 en / es 示例报告，另开 Claude 子对话复核，通过后存入 `annual-samples/annual-west.<locale>.ts`
- [x] 7.3 `/yearly-forecast`、`/es/pronostico-anual` 页面与注册
- [x] 7.4 西方站色带点亮、页脚加年运报告、personal year 各页 / 出生星盘 / 水逆日历 / 12 星座页导流
- [x] 7.6 设计师 12-09 验收后的跟进：手机上行运两块改一栏、主数写成「22/4」「11/2」、示例报告开头两块说明合成一块（东西两站）、色带出现时月相卡去掉「2027」徽标。验证：单测、本地生产构建截图（`west-design-fix/`）
- [x] 7.5 【主控】预发截图交设计师（西方站部分），上线、核实、回报
  - 设计师 12-09 验收通过，v0.1.78 上线并核实，回报 saas总管
