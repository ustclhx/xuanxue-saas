## Why

近 30 天干支日未登录访客点「解锁详批」后全部被带到登录页，4 人里 3 人 2–3 秒内离开。解锁卡先给人看价格和「需要登录」，登录页写的是「欢迎回来」，不提他要的报告，也不说新注册送的积分够免费拿这一份；Google 一键登录和邮箱密码表单分量差不多。增长官提案、总管已决定做（2026-12-03）。

## What Changes

- 解锁卡（仅未登录、且运行时注册赠送 ≥ 这份详批价格时）：主文案说「新注册送 N 积分，这份免费拿」，按钮「免费获取」，原积分与价格降为次要一行；已登录用户不变。
- 从解锁进入的登录页（回跳地址里有效的详批解锁令牌）：标题针对这份详批，副标题写赠送与「这份免费」，注册语气；Google 为实心主按钮；邮箱方式收起，展开默认邮箱验证码；「已有账号？登录」原地切回现有登录界面。
- 登录页与注册页互相跳转保留回跳地址；从解锁来到注册页时提示密码注册需验证邮箱才到账。
- 「用这个结果问 AI」的令牌标记为对话意图，不触发上述登录页。
- 埋点：`unlock_click`、`sign_up`、`generate_success` 加属性 `entry`（从解锁来为 `unlock`，否则 `(none)`）。
- 所有数字从配置与运行时价格取；加守卫：写了「免费」的地方赠送一定够。

不改：赠送数量、价格、付费墙规则、登录注册的校验/人机验证/会话、不带解锁令牌的登录页。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `paid-readings`：解锁入口对未登录访客的免费说明；从解锁进入的登录与注册页。
- `product-analytics`：事件属性加 `entry`。

## Impact

- 项目自有：`features/readings/{unlock-card,unlock,readings.functions,signup-offer,unlock-auth.functions,unlock-sign-in}.ts(x)`、`features/ai/ask-ai-entry.tsx`、6 个语言目录的 `readings.json`。
- 模板文件（只加接入点或几行）：`routes/(auth)/login.tsx`、`register.tsx`、`features/auth/oauth-button.tsx`、`packages/shared/src/analytics.ts`、`features/analytics/{server,track}.ts`、`apps/jobs/src/notifications/analytics.ts`、`server/auth.ts` 或注入点。
- 外部：Plausible 两站放行 `entry` 属性（`growth:provision`）。
- 无数据库迁移、无新 Cookie、无密钥。
