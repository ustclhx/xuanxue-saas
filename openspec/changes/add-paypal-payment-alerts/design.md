# Design

## D1 只读发现，与补扣款完全分开

新任务 `paypal_unrecorded_scan` 登记在十分钟组已有任务之后。候选：创建满 20 分钟仍待付款的 PayPal 购买，以及一小时内被判失败的（覆盖补扣款任务把超过 72 小时的订单批量判失败的情形）；已告警的（审计 `billing.paypal.unrecorded_alerted`）排除；按创建时间升序，每轮 50 条。对每单调用现有 `getOrder`，从订单原始数据读第一笔扣款；扣款为 `COMPLETED` 或 `PARTIALLY_REFUNDED` 且已满 10 分钟、发告警前复查本地仍为待付款或失败，才告警。

不写订单（状态与 `updated_at` 都不动，补扣款任务的轮转顺序不受影响），不入账，不发起任何写请求。15 秒截止在本任务内用计时器实现，不改共用的请求、取令牌与快照代码。

## D2 每单只告警一次

入队成功后写审计 `billing.paypal.unrecorded_alerted`（targetId 为购买 ID），之后该订单不再查询、不再告警。入队失败不写标记，下一轮重试。标记查询带空间 ID，走审计表的空间索引。不做再提醒：处理记录见运行手册。

## D3 回调被拒告警

在 HTTP 入口判断：请求带平台签名头（PayPal `paypal-transmission-sig`、Stripe `Stripe-Signature`）且在入库前被拒（验签失败或其他入库前异常）时，发 `webhook.rejected`，sourceId 为 `<服务商>:<verify|intake>:<UTC 日>`。合并用 KV 记号（`ops:webhook.rejected:<sourceId>`，两天过期）：当天已入队跳过，入队成功才写记号；KV 不可用时照常入队，由运营通知按事件去重。不经数据库，应答状态码不变。不带签名头的请求只记日志。签名头判断在入口完成，不改支付适配器。

## D4 告警内容

运营通知消息新增可选字段 `site`、`reference`（订单号末 6 位）、`remoteStatus`、`detectedAt`，消费者校验格式后写进告警正文；不含邮箱、姓名、支付账号。
