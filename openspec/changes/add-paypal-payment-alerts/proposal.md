# Proposal

## Why

PayPal 一次性订单的积分只靠付款回调发放。回调验签一直失败时，买家已被扣款，本地订单却停在待付款，之后被补扣款任务判失败，积分不发，也没有任何告警。生产 PayPal 至今没有真实付款走通过（2026-12-03 只读排查报告第 4 节第 2、4 条）。主人决定先只做发现和告警，自动补入账以后另行立项。

## What Changes

- 新增单独的每日只读任务 `paypal-unrecorded-scan`（触发 `30 5 * * *`）：近 35 天未入账的 PayPal 订单逐个查，发现已扣款的发运营告警 `payment.unrecorded`（站点、订单号末 6 位、金额币种、PayPal 状态、发现时间、应发积分数与有效期），同一订单每天最多一条、未处理的次日再提醒。
- 付款回调带签名头却在入库前被拒时发运营告警 `webhook.rejected`，同一服务商、同一类、同一 UTC 日合并一条（KV 记号，不经数据库）。
- 运行手册 `docs/runbooks/paypal-unrecorded.md`：收到告警后怎么核对、怎么让积分到账、怎么标记已处理。

不改任何订单状态，不入账，不改扣款、补扣、退款与回调入账路径，不加数据库列或表。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `payments`：新增「PayPal 已扣款未入账告警」「付款回调被拒告警」两项要求。

## Impact

- 代码：`packages/billing/src/paypal-unrecorded.ts`（新）；`apps/jobs/src/cron/paypal-unrecorded.ts`（新）、`handlers.ts`、`bulk-job-registry.ts`、`notifications/operations.ts`、`wrangler.jsonc`（新增触发）；`apps/web/src/features/billing/webhook-http.ts`、`features/notifications/operations.ts`、`routes/api/billing/webhooks/$provider.ts`。
- 文档：`docs/05-billing.md`、`docs/bulk-jobs.md`、`docs/platform-capabilities.md`、`docs/runbooks/production-xuanxue.md`、`docs/runbooks/operations-notifications.md`、`docs/runbooks/paypal-unrecorded.md`、`docs/third-party.md`。
- 无迁移、无新配置、无新密钥。告警能否送达取决于后台「运营通知」渠道配置。
