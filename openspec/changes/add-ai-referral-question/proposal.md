# 变更提案：ganjiday 的 AI 引荐问询

## Why

ganjiday.com 有一部分访客由 ChatGPT、Perplexity、Claude 引荐而来，但统计只知道「从哪来」，不知道他们问了什么。知道原话，才能判断该补哪些内容、哪些页面被 AI 引用。

## What Changes

- 东方站的免费工具出结果后，首次来源是上述三家 AI 的访客，在结果与解锁卡之后、说明长文之前多看到一张小卡片：一句问题、一个文本框、「提交」与「关闭」。完全选填，不弹窗，关闭或提交后不再出现。
- 新增匿名写入接口 `POST /api/ai-prompt`（只在东方站），来源由服务端从首触 Cookie 重新判定，全站每个 UTC 日最多 300 条。
- 新增表 `ai_prompt_answer`，不存账号、IP 与设备信息；保留 12 个月，由每日 03:00 组清理。
- 管理员 MCP 新增只读工具 `ai_prompts.list`。
- 东方站五种语言的隐私政策补收集说明与保留期限。

不做：西方站、首页、登录注册页、`/app`、报告页；后台页面；新的统计事件；人机验证；关联账号。

## Capabilities

### New Capabilities

- `ai-referral-question`：AI 引荐访客的选填问询——来源判定、显示条件、匿名写入、保留与只读查询。

### Modified Capabilities

（无：批量任务、管理员 MCP 与工具页的既有要求不变，新增内容按现有规则登记。）

## Impact

- 代码：`packages/shared`（来源判定）、`packages/db`（表、迁移 0040、清理）、`apps/web`（卡片、接口、隐私政策）、`apps/jobs`（清理任务）、`plugins/admin-mcp`（工具）。
- 数据库只增表，旧代码不受影响，可直接回滚代码。
- arcanumber.com 的页面、文案、配置与网站地图不变；卡片代码不下载，接口 404。
