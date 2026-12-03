# PayPal 已扣款但未入账：收到告警怎么处理

两种运营告警（change `add-paypal-payment-alerts`）都意味着：可能有买家付了钱却没拿到积分。系统**不会自动补积分**，需要人工处理。

| 告警 | 意思 |
|---|---|
| `payment.unrecorded`（PayPal has captured this payment but it is not recorded here…） | 定时任务发现某笔 PayPal 订单在 PayPal 已扣款（状态 `COMPLETED` 或 `PARTIALLY_REFUNDED`，扣款满 10 分钟），本站仍是待付款或已判失败。告警里有站点（`west` = arcanumber.com，`east` = ganjiday.com）、PayPal 订单号末 6 位、金额币种、PayPal 状态和发现时间。**每笔订单只告警一次。** |
| `webhook.rejected`（Payment webhook rejected before processing…） | 平台发来的付款回调被拒（验签不通过或回调配置缺失），回调没有入库。同一服务商、同一类、同一天只告警一次。PayPal 的回调被拒时，付款不会自动发积分，通常随后会出现 `payment.unrecorded`。 |

## 1. 核对这笔订单

1. 后台 **计费 → 一次性购买**（`/admin/billing/purchases`），按站点筛选，找订单号以告警末 6 位结尾、金额相同的那笔，记下所属空间。状态是「待付款」或「失败」即确认未入账；若已是「已付款」，说明回调后来到了，无需处理。
2. PayPal 商家后台（生产为 paypal.com，预发为 sandbox.paypal.com）按订单号核对确有这笔收款。

## 2. 让积分到账（优先自动方式，二选一，不要两样都做）

**A. 修好回调，让 PayPal 重新送达（推荐）**：同时出现 `webhook.rejected` 时，先检查生产 PayPal 应用的回调地址和 `PAYPAL_WEBHOOK_ID` 是否一致（改密钥属于先问清单）。修好后，PayPal 会在扣款后 3 天内自动重试未成功的回调（最多 25 次）；也可以在 PayPal 开发者后台的 Webhooks Events 页面（Live / Sandbox 分开）找到这笔的 `PAYMENT.CAPTURE.COMPLETED` 事件点 **Resend**（只能查最近 30 天）。回调入库后订单自动变为「已付款」并发放积分，「失败」的订单也会恢复。
出处：[PayPal Webhooks](https://developer.paypal.com/api/rest/webhooks/)、[Webhooks Events dashboard](https://developer.paypal.com/api/rest/webhooks/events-dashboard/)、[Resend event](https://developer.paypal.com/api/webhooks/v1/webhooks-events-resend)，2026-12-03 核对。

**B. 手工补积分**（回调无法重新送达时，例如已超过 3 天且找不到事件）：后台 **积分**（`/admin/credits`）或管理员 MCP `credits.adjust`，给该空间加上这个积分包的积分数，原因写 `PayPal 订单 …<末6位> 已扣款未入账，人工补发（payment.unrecorded）`。**补完之后不要再重发回调**，否则会再发一次积分；若之后回调仍然到达，用 `credits.adjust` 扣回多发的部分，原因同样写明订单号。

## 3. 标记已处理

- 方式 A：订单在后台显示「已付款」即处理完毕，无需另外标记。
- 方式 B：`credits.adjust` 写入的审计（原因里带订单号）就是处理记录；订单本身仍显示待付款或失败，属正常。
- 在运维 bot 的这条告警下回复处理结果（A 或 B、订单号末 6 位）。系统不会对同一订单再次告警。
