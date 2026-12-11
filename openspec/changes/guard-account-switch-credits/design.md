# 技术设计：旧页面换账号后扣积分防护与操作出错提示补齐

## 背景与约束

- 现有项目已具备 `@xuanxue/auth/account-user`（`ACCOUNT_USER_HEADER`、`ACCOUNT_SWITCHED`）、`assertAccountUser`、`withAccountUser`、`usePageAccount`/`pageAccountId`、`sessionEndMessage` 与 `usePageLocale`。
- 公开页首页脚本 gzip 预算上限 `264,200 B` 且不得引入 `zod`。
- 禁止为跨标签页同步增加定时轮询或查库，守住 Neon 无真实用户缩容到零基线。

## 关键决策

### D1：HTTP 扣积分/停止端点使用 `ACCOUNT_USER_HEADER` 请求头核对
- 在 `apps/web/src/server/account-user.ts` 新增 `assertRequestAccountUser(request, sessionUserId)`：当请求头携带 `x-xuanxue-account-user` 且值与 `sessionUserId` 不一致时，调用 `assertAccountUser` 抛出 `409 AppError(ACCOUNT_SWITCHED)`。
- 在 `/api/readings`、`/api/ai/chat`、`/api/ai/chat/stop`、`/api/ai/chat/$messageId/stop` 紧跟 `requireFreshSession` 之后调用，早于任何空间解析、落库与预扣。不改变 HTTP JSON 请求体结构，向后兼容旧客户端。

### D2：13 个 Server Function 在 `withWorkspace` 前插入 `withAccountUser`
- 覆盖：`checkoutCustomer`、`manageCustomerSubscription`、`confirmCustomerCheckout`、`requestCustomerRefund`、`deleteReading`、`createConversation`、`renameConversation`、`setConversationArchived`、`startSubjectConversation`、`startTemporarySubjectConversation`、`setMessageFeedback`、`getFollowUps`、`createDailyChatLink`。
- `withAccountUser` 置于 `withWorkspace` 之前，确保单租户下旧页带原空间 `slug` 换号时返回 `409 ACCOUNT_SWITCHED` 而非先被 `withWorkspace` 拦成 404；入参新增可选 `accountUserId: z.string().min(1).optional()`，兼容已有调用与 `z.strictObject`。

### D3：独立文件 `unlock-check.functions.ts` 导出 `POST checkReadingOffer`
- `getReadingOffer` 位于 `readings.functions.ts` 且被路由 loader 引用（处于首页闭包内），且为可降级 GET；点击解锁前需要强校验身份并防止替新号领取每日积分。
- 新建 `apps/web/src/features/readings/unlock-check.functions.ts`（仅 `unlock-card.tsx` 导入）导出 `POST checkReadingOffer`，挂 `[withAccountUser]`，仅校验通过后执行 `checkDailyCredits` 与报价/余额查询，实现首页闭包零增长并自动受 `session-end.scan.test.ts` 守卫。

### D4：解锁卡与年度页初始账号锁定及访客中途登老号拦截
- `viewer-store.ts` 新增只读无副作用 `peekViewerUserId()` 读取内存缓存中的个人空间所属用户 ID（无网络请求），兜底年度页异步挂载 `<ReadingUnlock>` 时的时间窗。
- `unlock-card.tsx` 用 `pageUserIdRef` 锁定初始账号、`usePageLocale()` 锁定初始语言；已锁存账号时绝不被后续 `getReadingOffer` 返回的新号覆盖。
- 访客页（`pageUserIdRef === null`）点击解锁刷新时，若 `current.viewer` 突变为非空（另一标签页登录了账号），按拍板决定拦截不扣费，留页提示 `account_errors_account_switched` 引导刷新页面，彻底杜绝「按钮写免费却扣老号付费积分」。
- 结账前 `savePending` 写入 `userId`，回跳自动续跑前核对 `pending.userId === current.viewer.userId`，不一致即中止提示换号。

### D5：对话页发送消息 401 留页保草稿与 `ChatSession` 懒锁存
- 因 `usePageAccount` 在 `useEffect` 登记，而 `ChatSession` 在渲染期构造，禁止在 `constructor` 读 `pageAccountId()`；改为在首次发送/停止/反馈/追问/改名请求前懒锁存 `this.#accountUserId ??= pageAccountId()`。
- `POST /api/ai/chat` 返回 `401 SESSION_REQUIRED` 时，`CHAT_ERRORS` 映射至 `account_errors_session_required`（按 `pageLocale`），`ChatSession` 留在本页并把刚发送内容放回输入框草稿，不跳走丢长段提问。

### D6：补齐吞错入口与升级 `session-end.scan.test.ts`
- `report-page.tsx`、`chat-page.tsx`、`conversation-list.tsx` 统一使用 `usePageLocale()`、`try/catch/finally`、`sessionEndMessage`、透传 `accountUserId` 及防连点状态；删除报告普通错误新增六语键 `readings_delete_failed` 并经 Gemini 4 Neon 独立复审。
- `session-end.scan.test.ts` 清空 7 条欠账（只保留 `getFollowUps`、`renameConversation` 两条后台自动操作），扩展支持 `withAccountUser`、命名空间导入、动态 `import()`，并要求 `TryStatement` 路径必须经过同作用域 `await` 且未经过未 `await` 的 `void`，同时添加扫描器防回归自测。

## 风险与回滚

- 风险 1：`usePageAccount` 登记晚于构造 → `ChatSession` 懒锁存并补单测覆盖。
- 风险 2：真访客解锁漏斗被误伤 → 严格区分 `pageUserIdRef === null` 与非空，回归 `reading-unlock` 全套用例。
- 风险 3：首页脚本体积超预算 → `checkReadingOffer` 独立文件并经 `pnpm build` 实测确认 `<= 264,200 B` 且不含 `zod`。
- 回滚：纯 `apps/web` 代码变更、无数据库迁移，直接回退生产版本即可秒级回滚。
