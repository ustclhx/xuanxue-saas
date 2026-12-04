# Tasks

> 一个合并请求完成 1–7；8 为上线。负责人：主控（Claude）。设计稿确认后开始 3、4。

## 1. 判定与数据

- [x] 1.1 `features/readings/signup-offer.ts`：`coversWithSignupBonus`，单测边界（相等、差一、赠送 0、价格 0）
- [x] 1.2 `ReadingOffer.signupBonus`；`/dev/readings` 演示数据覆盖免费、赠送不足、已登录三态
- [x] 1.3 解锁令牌 `intent`（缺省 reading）；`ask-ai-entry.tsx` 签发 `chat`；旧令牌兼容测试

## 2. 解锁上下文

- [x] 2.1 `getUnlockSignIn({ redirect, locale })`：回跳校验、验签、排除 chat、读运行时价格；失败返回 null；单测含篡改、过期、chat、调价

## 3. 解锁卡

- [x] 3.1 未登录且 covers 时的主文案、按钮、次要价格行；其他情况不变；组件测试
- [x] 3.2 首页闭包实测：按需加载后 CI 353,495 B；预算经 saas总管批准 2026-12-03 放宽到 354,000 B，改动在模板 0.14 同步（#341）里做，注释写明原因与条件

## 4. 登录与注册页

- [x] 4.1 `login.tsx` 接入点（loaderDeps、loader、条件渲染、注册链接带 redirect）
- [x] 4.2 项目组件 `UnlockSignIn`：标题、副标题、Google 主按钮、邮箱收起→验证码、「已有账号？登录」
- [x] 4.3 `OAuthButton` 可选 `variant`（默认不变）；`OtpSignIn` 由登录页作为表单传入（不导出）
- [x] 4.4 `register.tsx`：登录链接带 redirect；解锁上下文下的验证邮箱提示
- [x] 4.5 无令牌 / 篡改 / 过期 / chat 时与主分支截图一致

## 5. 埋点

- [x] 5.1 `AnalyticsProps.entry`；`unlock_click` 未登录 `entry=unlock`
- [x] 5.2 `sign_up`：`getOAuthState().callbackURL` 或同源 `Referer` 取令牌验签 → 队列字段 `entry` → jobs 写 Plausible 属性；测试含伪造、chat
- [x] 5.3 `generate_success`：登录回跳后自动生成成功带 `entry=unlock`；AI 对话为 `(none)`
- [x] 5.4 `docs/analytics.md` 写明 `entry` 口径与筛选方法

## 6. 文案

- [x] 6.1 6 个目录的新文案（数字全用占位符）；Gemini 顾问改；非中文回译核对，记录在私有验收目录
- [x] 6.2 守卫测试：新键不含阿拉伯数字；所有详批默认价格 ≤ 注册赠送

## 7. 验证

- [x] 7.1 `pnpm check`、`typecheck`、`check:deps`、`test`、`build` 全绿
- [x] 7.2 e2e `reading-unlock.spec.ts` 更新并加「未登录→解锁登录页→验证码新注册→回跳生成」
- [x] 7.3 两站、手机与桌面、深浅色截图交设计师验收

## 7b. 审查 r1 与设计师验收修正

- [x] 7b.1 已登录访客（含重开旧的解锁登录链接）不显示免费说明；e2e 覆盖
- [x] 7b.2 文案写明首次注册、每个邮箱一次；不够付 / 无赠送不承诺自动生成；Gemini 审、Codex 回译；守卫测试
- [x] 7b.3 回跳生成按报告保存状态记成功，部分正文后失败记 generate_fail；单测覆盖并在旧逻辑下验证会失败
- [x] 7b.4 后台提价后卡片、登录页、注册页不写免费的 e2e（真实报价，不注入）
- [x] 7b.5 韩语说明不断词；分隔符前不换行空格及守卫；展开邮箱后 Google 描边（两站同一逻辑）
- [x] 7b.7 卡片上未登录且不够付时的「需要登录」说明：自动开始改为以积分足够为条件；Gemini 审、Codex 回译；守卫测试覆盖
- [x] 7b.6 第二轮验收截图（西方站深色先存主题、桌面卡片对准主文案到按钮）

## 7c. 审查 r2 修正

- [x] 7c.1 免费与自动生成以「符合赠送条件」为前提、说明部分邮箱域名不参与（六语，Gemini 审、Codex 回译）；守卫测试检查条件与域名说明；e2e：黑名单邮箱从解锁登录页注册不到账、不自动生成
- [x] 7c.2 只有报告保存状态为 ready 才记 generate_success（部分正文、截断、读取失败均不记），回归测试在旧实现上失败
- [x] 7c.3 e2e：第一跳回跳地址指向发起工具页且带解锁令牌；注册链接的回跳与登录页解析后完全一致

- [x] 7c.4 设计师 r3：英文 sign‑ups 用不换行连字符（守卫测试检查各语言词内连字符）；西语卡片主文案缩到三行（Codex 回译）；日文主文案按短语断行（break-phrase）

## 8. 上线（协调者）

- [ ] 8.1 `growth:provision --env production --only plausible` 预览后 apply 放行 `entry`
- [ ] 8.2 staging 验收后发布生产，回报上线日期
