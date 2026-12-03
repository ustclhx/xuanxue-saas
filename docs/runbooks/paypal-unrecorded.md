# PayPal 已扣款但未入账：收到告警怎么处理

两种运营告警（change `add-paypal-payment-alerts`）都意味着：可能有买家付了钱却没拿到积分。系统**不会自动补积分**，需要人工处理。告警只在后台「设置 → 运营通知」配好渠道时送达（见 [运营告警渠道配置](operations-notifications.md)）。

| 告警 | 意思 |
|---|---|
| `payment.unrecorded` | 定时任务发现某笔 PayPal 订单在 PayPal 已扣款（`COMPLETED` 或 `PARTIALLY_REFUNDED`，扣款满 10 分钟），本站仍是待付款或已判失败。正文：`Reference`（**本站订单 ID**）、`Workspace`（空间 ID）、`Site`（`west` = arcanumber.com，`east` = ganjiday.com）、PayPal 订单号末 6 位、金额币种、PayPal 状态、发现时间。同一订单通常只告警一次；极端情况下（入队后系统中断）可能重复一条，内容相同。 |
| `webhook.rejected` | 收到一条带签名头的付款回调，但在入库前被拒（验签不通过、验签或入库出错、或服务商未配置）。**签名头可以伪造，这只说明「收到未经核实的被拒回调」**，不代表 PayPal 一定发过。同一服务商、同一类（`verify` / `intake` / `unconfigured`）、同一天通常只告警一次。PayPal 的回调被拒时，已扣款的订单不会自动发积分，通常随后会出现 `payment.unrecorded`。 |

## 1. 核对这笔订单（在告警所写的站点后台操作）

1. **后台 → 计费 → 一次性购买**，按空间（告警的 `Workspace`）筛选，找订单 ID 等于告警 `Reference` 的那笔。状态「已付款」说明回调后来已入账，处理结束；「待付款」或「失败」继续。
2. **后台 → 审计日志**，按同一空间、操作 `billing.paypal.unrecorded_found` 筛选，目标 ID 为该订单 ID 的那条，详情里有完整的 PayPal 订单号 `providerOrderId` 和扣款时间。
3. 到 PayPal 商家后台（生产 paypal.com，预发 sandbox.paypal.com）按完整订单号核对：确有这笔收款，并看是否已有退款。
4. **后台 → 积分**（或管理员 MCP `credits.grants` / `credits.ledger`）按空间查看积分批次与流水，确认这笔订单没有发过积分（积分包的入账批次来源为 `purchase`）。

## 2. 让积分到账（二选一，不要两样都做）

**先看退款**：PayPal 显示已全额退款，不需要补积分，跳到第 3 步记录。已部分退款时**不要按整包补**：回调入账会按退款后的金额处理（部分退款的订单可能不发积分），请按实际保留的金额决定是否补、补多少，并在原因里写明。

**A. 修好回调，让 PayPal 重新送达（推荐，适用于没有退款的订单）**：先检查生产 PayPal 应用的回调地址和 `PAYPAL_WEBHOOK_ID` 是否一致（改密钥属于先问清单）。修好后，PayPal 会在首次投递后 3 天内自动重试未成功的回调（最多 25 次）；也可以在 PayPal 开发者后台的 Webhooks Events 页面（Live / Sandbox 分开，只能查最近 30 天）找到这笔的 `PAYMENT.CAPTURE.COMPLETED` 事件点 **Resend**。回调入库后订单变为「已付款」并按积分包发放积分，「失败」的订单也会恢复。之后回到第 1 步核对订单状态与积分流水，确认确实到账。
出处：[PayPal Webhooks](https://developer.paypal.com/api/rest/webhooks/)、[Webhooks Events dashboard](https://developer.paypal.com/api/rest/webhooks/events-dashboard/)、[Resend event](https://developer.paypal.com/api/webhooks/v1/webhooks-events-resend)，2026-12-03 核对。

**B. 手工补积分（回调无法重新送达时，例如已超过 3 天且查不到事件）**：
1. **后台 → 计费 → 套餐** 查这个积分包的积分数（单次包、5 次包各自的积分数以页面为准）。
2. **后台 → 积分**，选该空间，「调整积分」→ 增加，填积分数；原因写 `PayPal 已扣款未入账，人工补发，订单 <本站订单 ID>，PayPal 订单 …<末6位>`。按提示重新验证后执行（管理员 MCP 为 `credits.adjust`，`kind: "grant"`）。
3. **后台 → 审计日志** 按空间、操作 `credits.adjust` 筛选，确认这条调整已生效、原因正确。
4. **补完之后不要再修回调重发这笔事件**：迟到的回调会再按积分包发一次。若之后它仍然到达，只能用「调整积分 → 收回」收回那一批的**剩余**积分（`credits.adjust` 的 `kind: "revoke"` 按批次收回，不能按金额扣回已经用掉的部分），已用掉的部分记录在案、按情况和买家沟通。

## 3. 标记已处理

- 方式 A：订单在「一次性购买」显示「已付款」、积分流水有这笔即处理完毕。
- 方式 B：`credits.adjust` 的审计（原因里带本站订单 ID）就是处理记录；订单本身仍显示待付款或失败，属正常。
- 已退款不补：在运维 bot 的这条告警下注明「已退款，无需补发」。
- 在运维 bot 的这条告警下回复处理方式（A / B / 已退款）和本站订单 ID。系统不会因为处理而再发告警。
