## ADDED Requirements

### Requirement: AI 对话与上下文入口的旧页换号防护及 401 保草稿
AI 对话全链路（`POST /api/ai/chat`、`POST /api/ai/chat/stop`、`POST /api/ai/chat/$messageId/stop`、`startSubjectConversation`、`startTemporarySubjectConversation`、`setMessageFeedback`、`getFollowUps`、`createChatContextLink`、`createDailyChatLink`）SHALL 在服务端核对页面初始账号，换号时拒绝执行并提示账号已切换。

- `ChatSession` MUST 在首次请求时懒锁存 `pageAccountId()`（不得在构造期一次性读取），在发送与停止请求头携带 `x-xuanxue-account-user`。
- 对话页发送消息 `POST /api/ai/chat` 返回 `401 SESSION_REQUIRED` 时，SHALL 留在当前页、将刚发送内容放回输入框草稿并在 `ChatErrorAlert` 按页面初始语言显示登录已过期提示，不跳离页面丢失草稿。
- 公开结果页「用这个结果问 AI」传入页面账号 ID 时，遇换号、过期或封禁 MUST 留在当前页告警，不跳转 `/login`。

#### Scenario: 旧对话页换号后发送消息或停止生成
- **WHEN** 账号 A 打开对话页，另一标签页换登账号 B，回到旧页发送消息或点击停止
- **THEN** 服务端返回 `409 ACCOUNT_SWITCHED`，旧页按初始语言提示账号已切换，刚输入草稿保留且账号 B 积分与对话无变化

#### Scenario: 对话页发送消息时登录已过期
- **WHEN** 对话页发送消息时服务端返回 `401 SESSION_REQUIRED`
- **THEN** 页面留在当前对话页，将刚发消息放回草稿并在错误提示区按页面语言显示登录已过期提示

### Requirement: 对话管理操作的出错提示与防卡死
对话页与对话列表的新建对话、对话改名、归档/取消归档操作 SHALL 携带页面初始账号 ID，用 `try / catch / finally` 捕获全部异常并经 `sessionEndMessage` 按页面初始语言展示对应提示，同时确保失败后恢复按钮可点击状态，MUST NOT 吞错或永久锁死按钮。

#### Scenario: 对话列表改名或归档遇到换号或服务失败
- **WHEN** 用户在对话列表执行新建、改名或归档时服务端返回 `409 ACCOUNT_SWITCHED` 或 500 错误
- **THEN** 列表展示对应页面语言的明确错误提示，且操作按钮解除禁用态可继续交互
