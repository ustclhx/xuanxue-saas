## Context

现状、两份方案与对照表见私有规划目录 `codex-specs/xuanxue-saas/unlock-login-funnel/{facts,synthesis}.md`（不入库）。要点：注册赠送 15（`template.config.ts`），七种详批生产价格均为 10，但价格是运行时设置可后台改；Google 与邮箱验证码新注册当场到账，邮箱+密码注册未验证邮箱时为 0；漏斗真相源是自建 Plausible；首页水合脚本预算只剩约 530 B，解锁卡在首页闭包内。

## Goals / Non-Goals

Goals：未登录访客在点解锁前后都清楚「新注册这一份免费」，且承诺在任何价格配置下都真实；登录页手机上一步完成注册；漏斗可按 `entry=unlock` 筛选。

Non-Goals：改赠送、价格、付费墙、认证行为；回到模板实现。

## Decisions

1. **免费判定只有一处**：`coversWithSignupBonus(credits, bonus)`，`bonus > 0 && credits > 0 && bonus >= credits`。`bonus` 来自 `templateConfig.billing.signupBonusCredits`（`credits.enabled` 关闭时为 0），`credits` 来自运行时价格。卡片、登录页、注册页提示都调用它。备选「静态检查默认价格」不够，后台改价不经代码。
2. **承诺 15 不写 20**：每日 5 积分可后台改、7 天过期、有月上限，不作承诺。
3. **登录页解锁上下文在服务端验签**：项目自有 `getUnlockSignIn({ redirect, locale })`，校验回跳地址、验签、排除 `intent: 'chat'`、读运行时价格；任何失败返回 null，登录页回到现有样子。不信任客户端解出的令牌。
4. **令牌加 `intent`**：`'reading' | 'chat'` 可选，缺省 reading，兼容已签发令牌；问 AI 签发 `chat`。
5. **登录页只加接入点**：`loaderDeps` 取 `redirect`，loader 并行取解锁上下文；有上下文时渲染项目组件，复用 `OAuthButton`（新增可选 `variant`，默认 outline 不变）和导出的 `OtpSignIn`（逻辑不动）。切到「已有账号」后渲染原登录界面。
6. **邮箱默认验证码**：验证码对新邮箱直接建号且邮箱已验证，当场到账；密码注册保留在完整登录界面与注册页，注册页在解锁上下文下提示需验证邮箱。
7. **`sign_up` 的 entry 在服务端判断**：Google 回调时读 Better Auth `getOAuthState().callbackURL`；验证码与密码注册读同源 `Referer`（登录页地址含 `redirect`）。取出令牌验签、非 chat 才记 `unlock`。不新增 Cookie。随队列消息新字段 `entry` 传给 jobs，jobs 写入 Plausible 属性；旧 jobs 忽略未知字段。
8. **`generate_success` 的 entry**：解锁卡在登录回跳后自动生成成功时传 `entry: 'unlock'`；`trackEvent` 增加可选 `entry` 入参。
9. **首页字节**：卡片与登录页的解锁接口、免费说明文案都按需加载，不进首页静态脚本；登录页路由只多一段按需加载代码，注册页提示在组件里取上下文。主分支合入 #338 后首页已到 353,377 / 353,500 B，本变更净增约 120 B（CI 353,495 B），再压只能让解锁登录页先显示普通登录页再切换（闪烁）。2026-12-03 saas总管批准把 `homeScriptGzipBudget` 放宽到 354,000 B（在模板 0.14 同步 #341 里改）；在「首页体积清单和收紧」做完之前，首页再超预算一律先腾空间，不再放宽。

10. **审查 r1 补充**：
    - 赠送只发首次注册、每个邮箱一次（两站共享、黑名单除外）：卡片主文案写「首次注册」，登录页与注册页写明「每个邮箱限一次」；赠送不够付或无赠送时不承诺自动生成。文案守卫检查这些措辞。
    - `getUnlockSignIn` 先查会话，已登录直接返回 null（不调用会领取每日积分的报价路径）。
    - 判定在服务端算好：报价返回 `freeBonus`（够付时为赠送额，否则 0），卡片只看 `freeBonus > 0`，少带一个函数进首页脚本。
    - 回跳生成用调用方刚读到的报价里的空间去读报告保存状态；流中途出错时只有保存状态为 ready 才记 `generate_success`。
    - 分隔符（· —）前在文案里写成不换行空格，守卫检查。

## Risks / Trade-offs

- 在另一站领过赠送的同邮箱、未登录的老用户也会看到「新注册送」→ 文案以「新注册」限定，价格仍可见。
- 模板 0.13.0 同步改登录注册人机验证 → 接入点少；实现前看同步合并请求，冲突我方 rebase。
- 模板文件分析代码各改几行 → 上线后把「注册入口属性」「OAuth 主按钮」「互链保留回跳」作为通用改进回馈模板（另开事项）。

## Migration Plan

无数据迁移。上线前 `pnpm growth:provision --env production --only plausible` 预览并 apply 放行 `entry`；jobs 与 web 同次发布（jobs 不晚于 web）。回滚即 revert。
