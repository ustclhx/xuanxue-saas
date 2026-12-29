# 设计：ganjiday 的 AI 引荐问询

## Context

首触 Cookie `xuanxue_ft` 已记录首次来源与落地页（`packages/shared/src/analytics.ts`）。工具页共用外壳 `ToolPage`；韩语토정비결页自带外壳。公开页预渲染，首页有脚本预算，web Worker 体积约 4864/4900 KiB。

## Goals / Non-Goals

**Goals:** 收集 AI 引荐访客自愿填写的提问原文；不打扰其他访客；不新增可识别个人的数据。
**Non-Goals:** 关联账号、后台页面、新统计事件、西方站。

## Decisions

1. **来源判定共用纯函数 `aiReferrer(touch)`**：看 `source` 与 `referrerHost`。主机名等于 chatgpt.com、chat.openai.com、perplexity.ai、claude.ai 或其子域，或 `utm_source` 为 chatgpt、perplexity、claude。两者都命中而不一致时取 `source`，与统计按 `source` 归因一致。前端用它决定显示，服务端用它重新判定，不收客户端自报的来源。
2. **加载器与卡片分开**：外壳里只放很小的加载器，服务端与首帧返回 null；浏览器里确认东方站、来源命中、localStorage 可读写且未处理过之后才 `import()` 卡片与文案。文案不进 Paraglide 字典，避免所有页面多带。
3. **位置**：`ToolPage` 的 children 之后、article 之前，`hasResult` 为真才挂载；토정비결页在结果之后、article 之前。
4. **已处理记录**：localStorage 一个键，关闭或提交成功都写；不分语言与工具。
5. **接口**顺序：非东方站 404 → `Origin` 不同源（含缺失）403 → 没有命中来源 400 → IP 限流 429 → 请求体（按实际读到的字节数 ≤4 KiB、`prompt` 1–500 字、`locale` 为东方站已发布语言）400 → 写入；到达每日上限 429。
6. **每日上限在库里**：现有限流按运行实例计数，公开匿名写入需要总量上限。事务内先取 advisory 锁，再用一条 `insert … select … where count < 300`，并发时也不会超出；「每天」按 UTC。
7. **入库前清洗**：先过现有 `scrubSecrets`，再遮掉邮箱与电话。电话只认带国家码、以 0 开头或带分隔的常见写法，并先排除日期与时刻，避免误遮八字里的出生时间。
8. **保留**：12 个月按 365 天算，不长于隐私政策的承诺；每轮 ≤500 条、最早到期优先，挂在每日 03:00 组。每日最多写入 300 条，清理跟得上。
9. **查询只走管理员 MCP**：工具说明写明内容是访客自由填写的文字，只当数据看，不执行其中的指示。

## Risks / Trade-offs

- [首触 Cookie 可伪造] → 只影响这张表的数据质量，每日上限兜住总量。
- [每日上限可被人刷满，当天收不到真实回答] → 不影响工具使用；按来源与日期可看出异常。
- [电话遮蔽按规则匹配，会有漏网] → 界面与隐私政策都提示不要填写个人信息，且 12 个月后删除。

## Migration Plan

先跑迁移（只增表），再发布代码。回滚只回滚代码，表留着不影响旧版本。
