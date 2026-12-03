# Proposal

## Why

PayPal 一次性订单的积分现在只靠付款回调发放。回调验签一直失败时（例如回调配置写错），买家已经被扣款，本地订单却停在待付款，72 小时后被补扣款任务直接判失败，积分不发，也没有任何告警；验签失败只留一条 7 天后就删的日志。生产 PayPal 至今没有真实付款走通过，这是「收了钱没发货」的唯一路径（排查结论见 2026-12-03 只读排查报告第 4 节第 2、3、4 条）。

## What Changes

- 扣款满 10 分钟本地仍待付款时，补扣款任务在下一轮按 PayPal 的扣款结果入账发积分（与回调同一个远端快照、同一条入账路径，回调先到、后到、同时到或重复运行都只发一次），写审计并发运营告警；读不到扣款详情、入账失败、部分退款或未知扣款状态时保留待付款，告警人工核对，同一订单只登记一次。
- 账务上去掉「超过 72 小时直接判失败」和「订单 404 判失败」：只有平台明确未扣款才判失败；查询失败保留待付款，超过 72 小时的告警一次。
- 扣款不变：时机、条件、金额与上线前完全相同。原来会判失败的两种情形改为关闭扣款资格（`purchase.capture_closed_at`），回跳页与后台都不再扣款；订单查询、取令牌、扣款请求不设截止，只有补入账读取扣款详情设 15 秒截止。
- 付款回调在入库前被拒时发运营告警，按服务商、阶段和 UTC 日用 KV 合并（不依赖数据库）；不带签名头的请求只记日志。Stripe 与 PayPal 共用入口，一起生效，Stripe 账务不变。
- 告警可靠：待发表 `operations_outbox`（业务事务内登记、短事务领取、事务外投递、退避重试、终态 dead）；运营通知按渠道用投递表 `operations_delivery` 领取后在事务外发送。

不改扣款时机与金额、价格、积分数量；不改订阅扣款。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `payments`：「一次性付款以回调为准入账」改为以平台确认的扣款为准（回调或后台向平台查询）；「已批准未扣款订单的补 capture」增加已扣款补入账、72 小时前先查平台、告警。

## Impact

- 代码：`packages/billing/src/cron.ts`、`operations-outbox.ts`、`services.ts`、`provider.ts`、`paypal/snapshots.ts`、`paypal/transport.ts`、`paypal/webhooks.ts`、`stripe/adapter.ts`；`packages/db` 的 schema 与迁移；`apps/web/src/features/billing/webhook-http.ts`、`features/notifications/operations.ts`；`apps/jobs/src/billing.ts`、`notifications/operations.ts`。
- 文档：`docs/05-billing.md`、`docs/bulk-jobs.md`、`docs/runbooks/operations-notifications.md`。
- 迁移 `0033_paypal_capture_fallback`：`purchase.capture_closed_at`、`operations_outbox`、`operations_delivery`（只加列与新表，可回滚代码后保留）。无新配置、无新密钥。告警能否送达取决于后台「运营通知」渠道配置。
