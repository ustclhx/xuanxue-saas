# 运营告警渠道配置

运营告警（`payment.succeeded`、`refund.requested`、`webhook.failed`、`webhook.rejected`、
`payment.recovered`、`payment.unrecorded`、`reconciliation.failed`、`queue.dead_letter`、
`ops.bulk_job.guard_tripped`、`admin.step_up.rescue`）由 jobs 的 events 队列消费者投递到后台配置的渠道。

| 事件 | 含义 | 要做什么 |
|---|---|---|
| `webhook.rejected` | 付款回调在入库前被拒（验签不通过或验签前失败），每服务商每类每天一条 | 检查平台后台的回调地址与 webhook ID 配置 |
| `payment.recovered` | PayPal 已扣款而回调没入账，补扣款任务已按 PayPal 结果发积分（每单一条） | 积分已发，无需补发；检查 PayPal 回调为什么没到 |
| `payment.unrecorded` | PayPal 订单可能已扣款但无法入账（读不到扣款详情、入账校验失败、部分退款或未知扣款状态、超过 72 小时仍查不到订单），订单保持待付款（每单一条） | 到 PayPal 后台核对该订单，必要时人工处理 |

后台三个渠道都没配或都失效时告警送不到任何人，配好后用一条测试告警确认能收到。同一事件在每个渠道尽量只发一次：投递前在 `operations_delivery` 领取「渠道 + 事件」（60 秒租约），发送成功后标记已发并写 `operations.sent.<渠道>` 审计；重复消息看到已发即跳过，看到租约未过则稍后重试。渠道已收到但标记失败时会重发一次：通用 webhook 带确定的 `Idempotency-Key` 供接收端去重，Telegram / Discord 可能收到两条。

入口：后台 **设置 → 运营通知**。
三个渠道互相独立，未配置的渠道直接跳过：

| 渠道 | 需要填写 | 何时投递 |
|---|---|---|
| Telegram | Bot token + Chat ID | 两项都有 |
| Discord | Webhook URL（`discord.com/api/webhooks/...`） | 有 URL |
| HTTPS webhook | Webhook URL（Webhook key 可选，见下） | 有 URL |

密钥与地址只存数据库 `setting` 表，不进 KV 缓存、不回显，审计记录中为 `[REDACTED]`；保存后立即生效。
输入框留空表示保留已配置值，勾选「清除」才会删除。

## 接入 Grok Bot webhook routine

1. 在 Grok Bot 的 routine 面板中创建或打开 webhook 触发的 routine，复制面板给出的 **Webhook URL**
   与 **sender key**（以面板显示为准，不要自行拼接地址）。
2. 后台「HTTPS webhook」一栏：URL 填入 **Webhook URL**，key 填入 **Webhook key**，保存。
   key 可选：接收端地址已含凭据时（如 Orca 的 `/hooks/<hookId>/<钥匙>` 地址）**留空**，否则接收端会因收到两份凭据而拒收。
   状态显示「已配置」即已填地址；只填 key 会显示「需配置地址」，不会投递。只清 key 用「只清除 Webhook 密钥」。
3. 地址必须是公网域名的 `https://`，不带端口、用户名密码或 `#` 片段；IP 字面量、`localhost`、
   `.internal` / `.local` 等内网后缀会被拒绝。

## 请求格式

```http
POST <Webhook URL>
Content-Type: application/json
Authorization: Bearer <Webhook key>   ← 只在填了 key 时发送
Idempotency-Key: <event>:<sourceId>

{
  "v": 1,
  "id": "<event>:<sourceId>",
  "event": "refund.requested",
  "sourceId": "<退款申请 ID>",
  "workspaceId": "<可选>",
  "amount": 199,
  "currency": "USD",
  "text": "New refund request\nReference: ...\n..."
}
```

- `amount` 为最小货币单位整数；`workspaceId` / `amount` / `currency` 视事件可能缺省。
- `text` 与 Telegram / Discord 的消息文案相同，可直接转发；结构化字段供 routine 自行解析。
- 填了 key 时接收端应校验 `Authorization`；无论哪种都应按 `id`（或 `Idempotency-Key`）去重：队列重试与死信重放可能重复投递。

## 失败与重试

- 4xx（408、429 除外）视为渠道配置错误（`OPERATIONS_WEBHOOK_REJECTED`，日志 `operations.channel_rejected`）：
  不重试，直接进死信；死信消费者告警时遇到同样的拒收，死信记录落库后即确认，不再每分钟重投。
- 其余非 2xx（408、429、5xx、3xx，不跟随重定向）或 5 秒超时视为暂时失败，以 503 语义进入队列重试，耗尽后进入死信。
- 每个渠道成功后写一条审计 `operations.sent.<telegram|discord|webhook>`（targetId 为 `<event>:<sourceId>`），
  重试只补发尚未成功的渠道。
- 投递失败不影响触发告警的业务流程。排查时查 jobs 日志中的 `OPERATIONS_WEBHOOK_DELIVERY_FAILED`；
  日志不包含地址与密钥。

staging / 生产的 URL 与 key 由运营者在各自环境后台手工填写，不写入仓库或 Wrangler 配置。
