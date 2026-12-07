# PayPal 已扣款但未入账：收到告警怎么处理

> **现状**：2026-12-07 起 PayPal 已在代码中关闭（`billing.providers` 改为 `['stripe']`，PR #384），部署后待核对线上。关闭期间：Cloudflare 导出的定时入口在进入错误监控与装配运行环境前结束本检查，Node 不注册该调度，共享任务函数也先判断；不读库、不写日志、不发告警；PayPal 回调返回 404、不发「回调被拒」告警。把 `'paypal'` 加回 `billing.providers` 后恢复。

两种运营告警（change `add-paypal-payment-alerts`）都意味着：可能有买家付了钱却没拿到积分。系统**不会自动补积分**，需要人工处理。告警只在后台「设置 → 运营通知」配好渠道时送达（见 [运营告警渠道配置](operations-notifications.md)）。

| 告警 | 意思 |
|---|---|
| `payment.unrecorded` | 每天 05:30（UTC）尝试检查一遍**订单创建后 35 天内**、本站仍是待付款或已判失败的 PayPal 订单；PayPal 显示已扣款（`COMPLETED` 或 `PARTIALLY_REFUNDED`）满 10 分钟的发这条告警。PayPal 显示已全额退款的不告警。正文：`Order`（**本站订单 ID**）、`Reference`（投递标识，本站订单 ID 加日期）、`Workspace`（空间 ID）、`Site`（`west` = arcanumber.com，`east` = ganjiday.com）、PayPal 订单号末 6 位、金额币种、PayPal 状态、发现时间（UTC），以及 `Credit pack`（积分包、应发积分数、有效天数）。同一订单每天最多一条，没处理完第二天会再提醒；极少数情况下同一天可能多一条，内容相同。检查每天有时间上限，订单很多或 PayPal 很慢时可能当天没查完，会记日志 `paypal_unrecorded_scan.incomplete`，没查到的第二天再查。查询失败的订单每笔另有一条日志 `paypal_unrecorded_scan.lookup_failed`，带 PayPal 返回的状态码，不带订单详情；阶段记为 `unknown`（取访问令牌和查订单分不开，401 多为凭据或账户问题）。PayPal 返回 404（本站本来就是待付款或已判失败）的算查过、没扣款，不记失败。 |
| `webhook.rejected` | 收到一条带签名头的付款回调，但在入库前被拒（验签不通过、验签或入库出错、或服务商未配置）。**签名头可以伪造，这只说明「收到未经核实的被拒回调」**，不代表 PayPal 一定发过。同一服务商、同一类（`verify` / `intake` / `unconfigured`）每天通常一条，偶尔多一条。PayPal 的回调被拒时，已扣款的订单不会自动发积分，通常随后会出现 `payment.unrecorded`。 |

## 1. 核对这笔订单（在告警所写的站点后台操作）

1. **后台 → 计费 → 一次性购买**（`/admin/billing/purchases`），按空间（告警的 `Workspace`）筛选，找 ID 等于告警 `Order` 的那笔，看「状态」「付款金额」。状态「已付款」说明回调后来已入账，处理结束；「待付款」或「失败」继续（未入账的订单「付款时间」为空，属正常）。
2. **后台 → 运维 → 审计日志**（`/admin/audit`），按同一空间、操作 `billing.paypal.unrecorded_alerted` 筛选，打开目标 ID 为该订单 ID 的那条「查看详情」：有完整的 PayPal 订单号 `providerOrderId`、PayPal 扣款时间 `capturedAt`（即实际付款时间，**UTC**，结尾带 Z）、价格 ID `planPriceId`（本功能上线前的旧记录可能没有）。
3. 到 PayPal 商家后台（生产 paypal.com，预发 sandbox.paypal.com）按完整订单号核对：确有这笔收款，并看是否已有退款。
4. **后台 → 用户与空间 → 积分调整**（`/admin/credits`）按空间筛选看积分批次；流水在 **用户与空间 → 空间 → 该空间详情 → 最近积分流水**。批次与流水不显示订单号：积分包入账批次来源为 `purchase`、到期时间为付款时间 + 有效天数，按这两点确认没有一批对应 `capturedAt` 这笔。

## 2. 这笔该发多少积分、有效期多久

- **首选告警里的 `Credit pack` 一行**：它取自这笔订单所属的积分包，和回调正常入账时发的一样（积分数为积分包当前的设定）。
- **对照价格表核对**（告警缺这一行或想复核时）：用订单的「付款金额」和币种在下表找积分包。表中含已下架的旧价格，旧价格订单按积分包当前积分数发放。有效期从**付款时间**起算：未入账的订单在后台没有付款时间，用审计详情里的 `capturedAt`。

  生产（2026-12-03 只读核对数据库的积分包与 PayPal 价格）：

  | 付款金额 | 积分包 | 积分数 | 有效期 |
  |---|---|---|---|
  | 0.99 / 1.99 / 2.99 USD（2.99 为在售价） | Starter Pack（`reading_single`） | 50 | 付款起 365 天 |
  | 3.99 / 6.99 / 7.99 USD（7.99 为在售价） | Value Pack（`reading_five`） | 150 | 付款起 365 天 |

  预发与生产不同（预发未同步新价格）：1.99 USD → Single Reading 100 积分，6.99 USD → 5-Reading Pack 500 积分，均 365 天。价格或积分数调整后同步更新本表。
- 有疑问时以审计详情里的 `planPriceId` 为准：它唯一对应一个积分包价格。

## 3. 让积分到账（二选一，不要两样都做）

**先看退款**：PayPal 显示已全额退款，不需要补积分，跳到第 4 步记录。已部分退款时**不要按整包补**：回调入账会按退款后的状态处理（部分退款的订单可能不发积分），请按实际保留的金额决定是否补、补多少，并在原因里写明。

**A. 修好回调，让 PayPal 重新送达（推荐，适用于没有退款的订单）**：先检查生产 PayPal 应用的回调地址和 `PAYPAL_WEBHOOK_ID` 是否一致（改密钥属于先问清单）。修好后，PayPal 会在首次投递后 3 天内自动重试未成功的回调（最多 25 次）；也可以在 PayPal 开发者后台的 Webhooks Events 页面（Live / Sandbox 分开，只能查最近 30 天）找到这笔的 `PAYMENT.CAPTURE.COMPLETED` 事件点 **Resend**。回调入库后订单变为「已付款」并按积分包发放积分，「失败」的订单也会恢复。之后回到第 1 步核对订单状态与积分流水，确认确实到账。
出处：[PayPal Webhooks](https://developer.paypal.com/api/rest/webhooks/)、[Webhooks Events dashboard](https://developer.paypal.com/api/rest/webhooks/events-dashboard/)、[Resend event](https://developer.paypal.com/api/webhooks/v1/webhooks-events-resend)，2026-12-03 核对。

**B. 手工补积分（回调无法重新送达时，例如已超过 3 天且查不到事件）**：
1. **后台 → 用户与空间 → 积分调整**，选该空间，调整积分 → 增加：积分数按第 2 步；过期时间填「`capturedAt` + 有效天数」——后台表单按浏览器本地时区填写，请先把审计里的 UTC 时间换算成本地时间（例如北京时间加 8 小时）；用管理员 MCP 时直接填带时区的 ISO 时间（如 `2027-12-03T12:31:37Z`）；原因写 `PayPal 已扣款未入账，人工补发，订单 <本站订单 ID>，PayPal 订单 …<末6位>`。按提示重新验证后执行（管理员 MCP 为 `credits.adjust`，`kind: "grant"`，`expiresAt` 为 ISO 时间）。
2. **后台 → 运维 → 审计日志** 按空间、操作 `credits.adjust` 筛选，确认这条调整已生效、原因正确；再在空间详情的「最近积分流水」看到这笔发放。
3. **补完之后不要再修回调重发这笔事件**：迟到的回调会再按积分包发一次。若之后它仍然到达，只能用「调整积分 → 收回」收回那一批的**剩余**积分（`credits.adjust` 的 `kind: "revoke"` 按批次收回，不能按金额扣回已经用掉的部分），已用掉的部分记录在案、按情况和买家沟通。

## 4. 标记已处理

- 方式 A：订单在「一次性购买」显示「已付款」、积分流水有这笔即处理完毕，之后也不会再提醒。
- 方式 B：`credits.adjust` 的审计（原因里带本站订单 ID）就是处理记录。订单本身仍显示待付款或失败，所以**订单创建后 35 天内每天仍会提醒一次**，看到原因里已有记录的订单可直接忽略。
- 已全额退款：PayPal 显示全额退款后不再告警。部分退款仍会每天提醒到订单创建后 35 天，在运维 bot 的这条告警下注明处理结论即可。
- 在运维 bot 的这条告警下回复处理方式（A / B / 已退款）和本站订单 ID。

实测记录（预发，2026-12-03，按本手册第 1、2 节只读走查一笔真实的沙箱未入账订单，并据走查结果修正了页面名称与付款时间取法）：`~/.claude/codex-specs/xuanxue-saas/paypal-failures/evidence/runbook-walkthrough.md` 与同目录截图（不在仓库内）。
