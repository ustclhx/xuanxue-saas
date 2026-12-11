# 变更提案：旧页面换账号后扣积分防护与操作出错提示补齐

## Why

当用户在一个标签页停留在已打开的排盘结果页、年度报告页、账单页或 AI 对话页，而在另一个标签页切换为另一账号登录后，浏览器的会话 Cookie 已变为新账号。当前全仓的扣积分、发起结账、订阅管理、申请退款与 AI 生成/对话入口未核对页面初始账号，点击后可能直接扣除新账号积分、替新账号领每日积分、或以新账号身份写入报告与对话；同时，公开结果页已登录用户在会话过期或被封禁时会误跳去登录页并丢失排盘输入。此外，删除报告以及对话页/对话列表的新建、改名、归档在请求失败时完全吞错或锁死按钮，且 `session-end.scan.test.ts` 存在 7 条历史欠账与两处静态扫描盲点。

## What Changes

1. **全仓扣积分、购买、订阅、退款与 AI 对话服务端换号硬拦截**：
   - 在 `apps/web/src/server/account-user.ts` 新增 `assertRequestAccountUser(request, sessionUserId)`，为 `POST /api/readings`、`POST /api/ai/chat`、`POST /api/ai/chat/stop`、`POST /api/ai/chat/$messageId/stop` 在 `requireFreshSession` 之后核对可选请求头 `x-xuanxue-account-user`，不一致时返回 `409 ACCOUNT_SWITCHED`。
   - 为 13 个 Server Function（`checkoutCustomer`、`manageCustomerSubscription`、`confirmCustomerCheckout`、`requestCustomerRefund`、`deleteReading`、`createConversation`、`renameConversation`、`setConversationArchived`、`startSubjectConversation`、`startTemporarySubjectConversation`、`setMessageFeedback`、`getFollowUps`、`createDailyChatLink`）在 `withWorkspace` 前插入 `withAccountUser` 并支持可选 `accountUserId`。
   - 新增独立文件 `apps/web/src/features/readings/unlock-check.functions.ts` 导出 `POST checkReadingOffer`（挂 `[withAccountUser]`），仅校验通过后查余额与领每日积分，不进入首页静态闭包；`getReadingOffer` 返回只读 `viewer.userId`。
   - `createChatContextLink` 接收可选 `accountUserId`，按换号（409 `account_switched`）、登录失效（401 `session_required`）、封禁（403 `banned`）与真访客（`login`）分流。
2. **前端锁定初始账号与页面语言、保留公开页结果并补齐出错提示**：
   - `viewer-store.ts` 增加只读 `peekViewerUserId()`，不发网络请求；`unlock-card.tsx` 锁定初始 `pageUserIdRef` 与 `usePageLocale()`，已登录点解锁走 `checkReadingOffer` + `/api/readings`（带请求头），访客页中途在另一标签页登老号点解锁拦截提示刷新，结账回跳核对 `pending.userId`，遇换号/过期/封禁留在本页不跳转、不丢结果且隐藏旧余额。
   - `AskAiEntry`、账单、退款、今日面板与 `ChatSession` 透传账号 ID；AI 对话发消息 401 时留页保留草稿并按 `pageLocale` 提示重新登录；补齐 `CHAT_ERRORS` 与停止生成错误提示。
   - 补齐报告列表删除报告（含六语 `readings_delete_failed`）、对话页新建/归档、对话列表新建/改名/归档的 `try/catch/finally` 与 `sessionEndMessage` 提示，消除按钮卡死。
3. **修复 `session-end.scan.test.ts` 两处盲点并清零 7 条欠账**：
   - 删除 `EXEMPT` 中全部 7 条欠账（仅留 2 条后台自动操作），`SESSION_MIDDLEWARE` 纳入 `withAccountUser`，支持命名空间导入与动态 `import()`，校验 `TryStatement` 必须经过同作用域 `await` 且非 `void`，并补充扫描器自测。

## Capabilities

### Modified Capabilities
- `user-auth`：补充扣积分与业务写入口的旧页换号硬拦截、可选账号头/参数协议与 `session-end` 静态扫描守卫规则。
- `paid-readings`：补充解锁卡初始账号锁定、点击前 `checkReadingOffer` 校验、访客中途登老号拦截、结账回跳换号拦截、已登录失效留页保结果与删除报告失败提示。
- `ai-chat`：补充对话发送/停止/对象对话/评分/追问/上下文链接/今日面板带去问 AI 的换号拦截、401 留页保草稿及对话管理出错提示。
- `payments`：补充结账、订阅管理、PayPal 确认与申请退款的旧页换号拦截。

## Impact

- 仅修改 `apps/web` 与对应测试、六语 `readings.json` 及 OpenSpec 文档；无数据库迁移、无 `template.config.ts` 变更、无公开页 SEO 变更。
- 所有新增请求头与 `accountUserId` 入参均可选，保持发布窗口向后兼容。
- `viewer-store.ts` 跨标签页刷新行为、已展开档案列表、未启用插件与个人空间非扣分普通写入（出生档案编辑/删除、通知已读）不在本批变更范围内。
