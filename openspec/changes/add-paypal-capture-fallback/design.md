# Design

## D1 补入账复用回调的快照与入账路径

订单快照新增 `OrderSnapshot.capture`（PayPal 取 `captures[0]` 的编号、原始状态与扣款时间）。扣款 `COMPLETED` 且满宽限时，调用与 `PAYMENT.CAPTURE.COMPLETED` 回调同一个 `getPayment` 取远端扣款快照，构造同一个 `payment.succeeded` 事件，走 `prepareBillingEvents` + `applyBillingEvent`。付款按 `(provider, provider_payment_id)` 唯一，积分按 `(source, source_ref=payment.id)` 唯一，来源一致性校验要求金额、扣款时间等完全相同——同源快照保证回调与定时任务的事件一致，唯一键保证只入账一次。只有完整扣款（快照状态 succeeded）才自动入账。

事务内先取空间计费锁（与回调同一把，可重入），再看该扣款是否已有付款记录：已有则说明回调先入账，本任务不记审计；没有且入账后订单变为已付款，才在同一事务写 `billing.paypal.cron_recorded`。

## D2 扣款后宽限 10 分钟

以扣款时间（`capture.createdAt`）判断：扣款不足 10 分钟只刷新轮转时间等回调，避免把正常付款（回跳页刚扣款）当作回调没有完成入账并误报。满 10 分钟后，由下一轮定时任务核对。

## D3 按平台明确状态分流，拿不到确定结果绝不判失败

| 平台结果 | 处理 |
|---|---|
| 扣款 COMPLETED，满宽限 | 补入账；读详情或入账失败 → 保留待付款，记一次未入账 |
| 扣款 PENDING | 只等待，不判失败、不再补扣 |
| 部分退款 / 全额退款 / 未知扣款状态 | 不自动入账，记一次未入账交人工核对 |
| 无扣款（或扣款 DECLINED/FAILED），APPROVED，未满 72 小时 | 按原规则补扣（同一幂等键） |
| VOIDED；CREATED/PAYER_ACTION_REQUIRED 超 3 小时；超 72 小时仍无扣款 | 判失败 |
| 查询失败：404、认证失败、超时、未知订单状态 | 保留待付款、下一轮再查；超过 72 小时记一次未入账 |

404 不再判失败：取令牌和订单接口的 404 无法区分订单不存在与权限问题（PayPal 文档说明权限不足也可能表现为 RESOURCE_NOT_FOUND）。被放弃的订单在 3 小时时按 CREATED 规则已判失败，不会因此长期滞留。读请求（GET 与取令牌）设 15 秒截止，超时按查询失败处理并轮转；扣款等写请求不设截止，行为不变。

## D4 告警、去重与可靠入队

| 事件 | 触发 | sourceId |
|---|---|---|
| `payment.recovered` | 本任务补入账成功 | 购买 ID |
| `payment.unrecorded` | 见 D3 | 购买 ID |
| `webhook.rejected` | 回调带签名头却验签不通过，或入库前失败 | `<服务商>:<verify\|intake>:<UTC 日>` |

- 待发记录：`billing.paypal.cron_recorded` 与 `billing.paypal.unrecorded` 两种审计随业务事务提交，即待发告警。`billing.paypal.unrecorded` 在空间计费锁内复查订单仍待付款、且该购买尚无记录才写入，并发两轮也只一条，回调已入账则不写。
- 入队：`enqueueOperationOnce` 按 `<事件>:<sourceId>` 取事务级咨询锁，没有 `operations.enqueued` 标记才发送，发送成功再写标记。每轮末尾补投 30 天内未入队的待发记录（每轮 50 条），所以首次入队失败下一轮补上，并发也只入队一次。回调入口的 `webhook.rejected` 用同一个函数，当天同类只入队一次，入队失败则下次被拒时重试。
- 投递：运营通知消费者按「渠道 + 事件」取咨询锁后检查 `operations.sent.<渠道>`、发送、写审计，重复消息并发消费也只发一次；发送失败不写标记，照常重试。
- 真实平台回调一定带签名头；`WebhookVerificationError.missingSignature` 标记缺头请求，只记日志不告警。PayPal 先检查签名头再检查 webhook ID 配置，缺配置时无签名的扫描请求仍按缺签名处理。
- 范围：回调被拒告警对 Stripe 与 PayPal 共用入口一起生效；Stripe 账务不变。

## D5 不做的

- 已退款订单的状态收口：不改共用入账函数，交人工核对（D3）。
