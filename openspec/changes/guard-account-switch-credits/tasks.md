# 任务清单：旧页面换账号后扣积分防护与操作出错提示补齐

## 1. 服务端换号硬拦截
- [x] 1.1 在 `apps/web/src/server/account-user.ts` 新增 `assertRequestAccountUser(request, sessionUserId)`，并在 `POST /api/readings`、`POST /api/ai/chat`、`POST /api/ai/chat/stop`、`POST /api/ai/chat/$messageId/stop` 紧跟 `requireFreshSession` 后接入。
- [x] 1.2 为 13 个 Server Function（`checkoutCustomer`、`manageCustomerSubscription`、`confirmCustomerCheckout`、`requestCustomerRefund`、`deleteReading`、`createConversation`、`renameConversation`、`setConversationArchived`、`startSubjectConversation`、`startTemporarySubjectConversation`、`setMessageFeedback`、`getFollowUps`、`createDailyChatLink`）在 `withWorkspace` 前插入 `withAccountUser` 并声明可选 `accountUserId`；`ReadingOffer['viewer']` 增加只读 `userId`。
- [x] 1.3 新增独立文件 `apps/web/src/features/readings/unlock-check.functions.ts` 导出 `POST checkReadingOffer`（挂 `[withAccountUser]`）与 `POST checkGuestUnlock`（访客点击前纯会话核对），仅校验通过后查余额与领每日积分；`getReadingOffer` 支持 `guest: true` 只读公开报价。
- [x] 1.4 更新 `createChatContextLink` 支持可选 `accountUserId` / `expectedGuest` 及 `account_switched` / `session_required` / `banned` / `login` 分流。

## 2. 前端账号锁定、留页保护与出错提示补齐
- [x] 2.1 在 `apps/web/src/features/workspace/viewer-store.ts` 新增三态只读快照 `peekViewerState()` 与挂载期身份锁存 `useInitialViewerState()` / `useLatchedViewerState()`（`viewer.functions.ts` 返回真实 `userId`）。
- [x] 2.2 改造 `apps/web/src/features/readings/unlock-card.tsx`、`apps/web/src/features/ai/ask-ai-entry.tsx` 与双站年度页（`yearly-tool/page.tsx`、`yearly-forecast/page.tsx`）：区分 `unknown`/`guest`/`signed_in(userId)` 三态并锁定页面语言；已登录点解锁与保存了发起账号（`Pending.userId`）的支付回跳（首查/挂载/轮询）全部走 `checkReadingOffer`；访客点解锁走 `checkGuestUnlock` 不替新号领每日积分；换号/过期/封禁留页不跳登录不丢结果。
- [x] 2.3 账单页、支付返回页（`billing-return.tsx` 直接读取父路由 `/app/$slug` 已加载上下文中的 `workspacePage.user.id` 并回落 `pageAccountId()`）、退款区、今日面板、AI 对话前端（含 `ChatSession` 懒锁存、`CHAT_ERRORS` 补齐、发消息 401 留页保草稿与停止错误提示）透传账号 ID。
- [x] 2.4 补齐 `report-page.tsx`（删除报告）、`chat-page.tsx`（新建/归档）、`conversation-list.tsx`（新建/改名/归档）出错提示、页面语言锁定与防连点/防卡死。
- [x] 2.5 在六语 `apps/web/messages/{en,es,ja,ko,zh-Hans,zh-Hant}/readings.json` 新增 `readings_delete_failed`，并经 Gemini 4 Neon 独立复审、存证至 `~/workspace/xuanxue-saas-evidence/item-255/neon-raw-1.txt`。

## 3. 静态扫描守卫升级与清零
- [x] 3.1 修复 `apps/web/src/features/auth/session-end.scan.test.ts`：清空 7 条历史欠账（只保留 2 条后台自动操作）、`SESSION_MIDDLEWARE` 纳入 `withAccountUser`、支持命名空间与动态导入、收紧 `TryStatement` 必须同作用域 `await` 且非 `void`，并补充防回归单测。

## 4. 自动化测试与工程验收
- [x] 4.1 补充服务端单测/集成测（4 个 HTTP 端点与 15 个 Server Function 409 换号拦截及正常未换号零变化、`checkReadingOffer` / `checkGuestUnlock` / `getReadingOffer({ guest: true })` 不替新号领每日积分）。
- [x] 4.2 补充前端单测（解锁卡含延迟挂载/支付回跳全链路/访客核对、问 AI、年度页延迟挂载、支付回跳父子挂载顺序、ChatSession、删除报告、对话页与对话列表）。
- [x] 4.3 补充 Playwright E2E（`account-switch-credits.spec.ts`：双站普通公开结果页换号/过期/封禁、已验证账号 B 的访客中途登老号与支付回跳中途换号且 B 每日积分 0 领取、应用区删报告/对话列表新建改名归档/对话页发消息换号与原页语言锁定；`billing-pages.spec.ts`：PayPal 首次自动确认与重试携带 `accountUserId`；年度延迟挂载与账单换号由单测/服务端守卫用例覆盖）。
- [x] 4.4 通过全量检查：`pnpm check`、`pnpm typecheck`、`pnpm check:deps`、`pnpm check:singletons`、`pnpm test`、`pnpm build`（首页脚本 gzip `<= 264,200 B` 且不含 `zod`）及定向 E2E。

## 5. 发布与线上验收（合并后由协调者执行）
- [ ] 5.1 Staging 双站双账号实测验收。
- [ ] 5.2 生产发布与双站健康/冒烟核对。
