## ADDED Requirements

### Requirement: 扣积分与敏感写入口的旧页换号硬拦截
应用区的扣积分、结账、订阅管理、退款、对话管理与报告删除入口 SHALL 支持核对页面加载时的账号身份，拒绝另一标签页切换账号后的旧页请求，且 MUST NOT 扣除新账号积分、替新账号领取每日积分或向新账号写入数据。

- HTTP 端点 `POST /api/readings`、`POST /api/ai/chat`、`POST /api/ai/chat/stop`、`POST /api/ai/chat/$messageId/stop` 收到 `x-xuanxue-account-user` 请求头且与当前实时会话用户不一致时，MUST 在任何空间解析、落库或预扣积分之前返回 `409` 及错误码 `ACCOUNT_SWITCHED`。
- Server Function 接入 `withAccountUser`（置于 `withWorkspace` 之前）并声明可选 `accountUserId`，传入值与当前会话用户不一致时 MUST 返回 `409 ACCOUNT_SWITCHED`；未传入时保持向后兼容。

#### Scenario: HTTP 端点收到不匹配账号头
- **WHEN** 当前会话为账号 B，请求 `POST /api/readings` 或 `POST /api/ai/chat` 时携带 `x-xuanxue-account-user: <账号 A 的 ID>`
- **THEN** 服务端返回 `409 ACCOUNT_SWITCHED`，账号 B 余额无变化且不创建任何预扣、报告或消息记录

#### Scenario: Server Function 收到不匹配 accountUserId
- **WHEN** 当前会话为账号 B，调用带 `withAccountUser` 的 Server Function 并传入账号 A 的 `accountUserId`
- **THEN** 服务端在进入 `withWorkspace` 之前返回 `409 ACCOUNT_SWITCHED`，不执行业务写入

### Requirement: 静态扫描守卫覆盖所有导入形式与异步捕获
`session-end.scan.test.ts` SHALL 识别静态具名导入、命名空间导入（`import * as ns`）与动态导入（`await import(...)`、`.then(...)`），并识别挂有 `withAccountUser` 的写入 Server Function；在判定 `try / catch` 是否接住错误时，MUST 确认异步写入经同作用域 `await`（或同块局部变量被 `await`）且未经未 `await` 的 `void` 丢弃，禁止误判放过。

#### Scenario: 静态扫描抓出未捕获或丢弃的异步写入
- **WHEN** 前端代码通过命名空间导入或动态 `import()` 调用受保护写函数，或在 `try` 块中使用 `void fn()` 或漏写 `await`
- **THEN** 静态扫描将其识别为未接住会话失效错误并报错；`void fn().catch(sessionEndMessage)` 与 `try { void (await fn()) }` 保持通过
