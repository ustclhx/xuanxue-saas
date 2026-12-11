# 任务清单：旧页面换账号后扣积分防护与操作出错提示补齐

## 1. 服务端换号硬拦截
- [x] 1.1 在 `apps/web/src/server/account-user.ts` 新增 `assertRequestAccountUser(request, sessionUserId)`，并在 `POST /api/readings`、`POST /api/ai/chat`、`POST /api/ai/chat/stop`、`POST /api/ai/chat/$messageId/stop` 紧跟 `requireFreshSession` 后接入。
- [x] 1.2 为 13 个 Server Function（`checkoutCustomer`、`manageCustomerSubscription`、`confirmCustomerCheckout`、`requestCustomerRefund`、`deleteReading`、`createConversation`、`renameConversation`、`setConversationArchived`、`startSubjectConversation`、`startTemporarySubjectConversation`、`setMessageFeedback`、`getFollowUps`、`createDailyChatLink`）在 `withWorkspace` 前插入 `withAccountUser` 并声明可选 `accountUserId`；`ReadingOffer['viewer']` 增加只读 `userId`。
- [x] 1.3 新增独立文件 `apps/web/src/features/readings/unlock-check.functions.ts` 导出 `POST checkReadingOffer`（挂 `[withAccountUser]`），仅校验通过后查余额与领每日积分。
- [x] 1.4 更新 `createChatContextLink` 支持可选 `accountUserId` 及 `account_switched` / `session_required` / `banned` / `login` 分流。

## 2. 前端账号锁定、留页保护与出错提示补齐
- [x] 2.1 在 `apps/web/src/features/workspace/viewer-store.ts` 新增只读无副作用 `peekViewerUserId()`。
- [x] 2.2 改造 `apps/web/src/features/readings/unlock-card.tsx` 与 `apps/web/src/features/ai/ask-ai-entry.tsx`：锁定初始账号与页面语言，已登录点解锁走 `checkReadingOffer` + `/api/readings` 请求头，访客中途登老号拦截提示刷新，结账回跳核对 `pending.userId`，换号/过期/封禁留页不跳登录不丢结果。
- [x] 2.3 账单页、支付返回页、退款区、今日面板、AI 对话前端（含 `ChatSession` 懒锁存、`CHAT_ERRORS` 补齐、发消息 401 留页保草稿与停止错误提示）透传账号 ID。
- [x] 2.4 补齐 `report-page.tsx`（删除报告）、`chat-page.tsx`（新建/归档）、`conversation-list.tsx`（新建/改名/归档）出错提示、页面语言锁定与防连点/防卡死。
- [x] 2.5 在六语 `apps/web/messages/{en,es,ja,ko,zh-Hans,zh-Hant}/readings.json` 新增 `readings_delete_failed`，并经 Gemini 4 Neon 独立复审、存证至 `~/workspace/xuanxue-saas-evidence/item-255/neon-raw-1.txt`。

## 3. 静态扫描守卫升级与清零
- [x] 3.1 修复 `apps/web/src/features/auth/session-end.scan.test.ts`：清空 7 条历史欠账（只保留 2 条后台自动操作）、`SESSION_MIDDLEWARE` 纳入 `withAccountUser`、支持命名空间与动态导入、收紧 `TryStatement` 必须同作用域 `await` 且非 `void`，并补充防回归单测。

## 4. 自动化测试与工程验收
- [x] 4.1 补充服务端单测/集成测（4 个 HTTP 端点与 14 个 Server Function 409 换号拦截及正常未换号零变化、`checkReadingOffer` 不替新号领每日积分）。
- [x] 4.2 补充前端单测（解锁卡、问 AI、ChatSession、删除报告、对话页与对话列表）。
- [x] 4.3 补充 Playwright E2E（公开结果页/年度页换号/过期/封禁/访客中途登老号/结账回跳换号、账单换号、删除报告与对话管理 4 类错误与换语言 Cookie 保持原页语言）。
- [x] 4.4 通过全量检查：`pnpm check`、`pnpm typecheck`、`pnpm check:deps`、`pnpm check:singletons`、`pnpm test`、`pnpm build`（首页脚本 gzip `<= 264,200 B` 且不含 `zod`）及定向 E2E。

## 5. 发布与线上验收（合并后由协调者执行）
- [ ] 5.1 Staging 双站双账号实测验收。
- [ ] 5.2 生产发布与双站健康/冒烟核对。
