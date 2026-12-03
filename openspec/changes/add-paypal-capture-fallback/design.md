# Design

主人约束（2026-12-03）：相对上线前的代码，扣款的时机、条件、金额没有任何变化；查询失败时账务保持待核对、不判失败，但扣款资格保持原来的截止条件。

## D1 扣款与账务分开

- **扣款**：后台补扣仍是「订单 APPROVED、扣款资格未关闭」时按同一幂等键请求扣款，与扣款记录的状态无关；回跳页仍在买家回来时请求扣款。原来把订单判失败、从此不再扣款的两种情形——创建超过 72 小时（每轮开头的批量更新）、订单查询 404——改为写 `purchase.capture_closed_at`：每轮开头对超过 72 小时的待付款批量写入，查询 404 时写入；`capturePurchase`（回跳页与后台共用）检查它。订单查询、取令牌、扣款请求都不设截止时间。新旧对照测试（`capture behaviour is unchanged`）在上线前的实现与本实现上都通过。
- **账务**：只有平台明确未扣款才判失败（作废、3 小时未批准、超过 72 小时仍无扣款）；订单查询失败（含 404、认证失败）保留待付款、下一轮再查。

## D2 补入账复用回调的快照与入账路径

订单快照新增 `OrderSnapshot.capture`（PayPal `captures[0]` 的编号、原始状态与扣款时间）。扣款 `COMPLETED` 且满 10 分钟（以扣款时间计）时，调用与 `PAYMENT.CAPTURE.COMPLETED` 回调同一个 `getPayment` 取远端快照，构造同一个 `payment.succeeded`，走 `prepareBillingEvents` + `applyBillingEvent`。付款按平台扣款编号唯一、积分按付款唯一、来源一致性严格校验，同源快照保证与回调事件一致。只有完整扣款（快照状态 succeeded）才自动入账。事务内先取空间计费锁，再看该扣款是否已有付款记录；本次把订单变为已付款才写审计 `billing.paypal.cron_recorded` 并登记告警。

这次 `getPayment` 是唯一设截止（15 秒，`getPayment(ref, { timeoutMs })`，只作用于它发出的 GET）的读取，超时按入账失败处理、保留待付款并轮转。

## D3 账务分流

| 扣款原始状态 | 账务处理 |
|---|---|
| COMPLETED，满 10 分钟 | 补入账；读详情或入账失败 → 保留待付款，登记一次待核对 |
| PENDING | 只等待 |
| 部分退款 / 全额退款 / 未知 | 不自动入账，登记一次待核对 |
| 无扣款或 DECLINED/FAILED | VOIDED、3 小时未批准、超过 72 小时 → 判失败；其余等待 |
| 订单查询失败 | 保留待付款；超过 72 小时登记一次待核对 |

## D4 告警

| 事件 | 来源 | sourceId |
|---|---|---|
| `payment.recovered` | 本任务补入账成功 | 购买 ID |
| `payment.unrecorded` | D3 的待核对 | 购买 ID |
| `webhook.rejected` | 回调带签名头却验签不通过，或入库前失败 | `<服务商>:<verify\|intake>:<UTC 日>` |

- **待发表 `operations_outbox`**：业务事务内登记，`dedupe_key = <event>:<sourceId>` 唯一（待核对在空间计费锁内复查订单仍待付款才登记）。每轮末尾短事务领取到期记录（`for update skip locked`，改为 `sending` + 5 分钟租约），事务外交给队列；成功改 `sent`，失败按次数退避（1 分钟起、最长 1 小时）回到 `pending`，第 20 次仍失败改为终态 `dead`（留表可查，本轮作为任务失败记日志）。租约过期的 `sending` 会被重新领取。`payment.unrecorded` 发出前重查订单，已不再待付款的改为 `skipped`。入队至少一次。
- **投递表 `operations_delivery`**：运营通知消费者对每个渠道用单条 upsert 领取 `<channel>:<event>:<sourceId>`（60 秒租约），事务外调用渠道，成功标记 `sent` 并写审计；失败释放租约、抛错交队列重试；重复消息看到 `sent` 跳过，看到租约未过抛可重试错误。渠道已收到但标记失败时会重发：通用 webhook 带确定的 `Idempotency-Key`，Telegram / Discord 可能收到两条。
- **回调被拒**：合并用 KV 记号（不依赖数据库）：当天已入队跳过，入队成功才写记号；KV 不可用时每次入队，由投递表去重。不带签名头的请求（`WebhookVerificationError.missingSignature`；PayPal 先查签名头再查 webhook ID 配置）只记日志。Stripe 与 PayPal 共用入口，Stripe 账务不变。
- 测试范围：`runPendingCaptures` 与 `flushOperationsOutbox` 接受仅供测试的 `workspaceIds`（`scripts/check-cleanup-scope.mjs` 检查）。

## D5 不做的

- 已退款订单的状态收口：不改共用入账函数，交人工核对（D3）。
