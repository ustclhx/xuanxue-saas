# Design

## D1 补入账复用回调的快照与入账路径

定时任务读到订单快照为已扣款（`OrderSnapshot.providerPaymentId` 新增，PayPal 取 `captures[0].id`）后，调用与 `PAYMENT.CAPTURE.COMPLETED` 回调同一个 `getPayment` 取远端扣款快照，构造同一个 `payment.succeeded` 事件，走 `prepareBillingEvents` + `applyBillingEvent`。付款按 `(provider, provider_payment_id)` 唯一，积分按 `(source, source_ref=payment.id)` 唯一，来源一致性校验要求金额、扣款时间等完全相同——同源快照保证回调与定时任务的事件一致，唯一键保证只入账一次。

事务内先取空间计费锁（与回调同一把，可重入），再看该扣款是否已有付款记录：已有则说明回调先入账，本任务不记审计、不告警；没有且入账后订单变为已付款，才在同一事务写 `billing.paypal.cron_recorded` 审计，提交后发 `payment.recovered`。

## D2 扣款后宽限 10 分钟

买家在回跳页扣款后，正常回调几分钟内到达（预发实测可延迟 2 分钟以上）。订单创建满 10 分钟不代表扣款满 10 分钟，所以以扣款时间（`paidAt`）判断：不足 10 分钟只刷新轮转时间等回调，避免把正常付款当作回调丢失并误报。

## D3 72 小时

去掉批量判失败，候选为创建超过 10 分钟的全部待付款 PayPal 订单（仍每轮 50 条、按 `updated_at` 轮转）。超过 72 小时的：已扣款补入账；扣款处理中（有扣款但状态 PENDING）继续等；其余判失败，已批准的也不再补扣（与原规则一致，扣款时机不变）。查询失败（非 404）不判失败。出错的行也刷新轮转时间，避免持续失败的订单占住名额。

## D4 告警与去重

| 事件 | 触发 | sourceId | 次数 |
|---|---|---|---|
| `payment.recovered` | 本任务补入账成功 | 购买 ID | 每单一次（订单变为已付款后不再被选中） |
| `payment.unrecorded` | 补入账失败；或超过 72 小时仍查不到平台 | 购买 ID | 每单一次（`billing.paypal.unrecorded` 审计存在则不再发） |
| `webhook.rejected` | 回调验签不通过或入库前失败 | `<服务商>:<verify\|intake>:<UTC 日>` | 每服务商每阶段每天一次（运营通知按审计标记去重） |

真实平台回调一定带签名头；`WebhookVerificationError` 新增 `missingSignature`，缺头的请求只记日志不告警，避免扫描器每天占掉告警名额。告警投递失败不影响入账与回调应答。

## D5 不做的

- 已退款订单的状态收口：这类订单 72 小时后判失败，钱已退回无损失；改入账函数会影响回调路径。
- 入口按审计先去重再入队：队列消费者已去重，入口不再多查一次库。
