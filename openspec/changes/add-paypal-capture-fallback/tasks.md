# Tasks

> 一个合并请求完成 1–4；5 为验收与上线。负责人：主控（Claude）。

## 1. 补入账与扣款资格

- [x] 1.1 `OrderSnapshot.capture`（编号、原始状态、扣款时间），PayPal 订单快照填写
- [x] 1.2 `runPendingCaptures`：扣款条件与原来相同；72 小时与 404 改为写 `capture_closed_at`；已扣款满 10 分钟补入账（同源快照、取锁后判定、同事务审计与登记告警）；按扣款原始状态分流账务；只有平台明确未扣款才判失败
- [x] 1.3 `capturePurchase` 检查 `capture_closed_at`（回跳页与后台共用）
- [x] 1.4 只有补入账的 `getPayment` 设 15 秒截止；订单查询、取令牌、扣款不设
- [x] 1.5 迁移 `0033_paypal_capture_fallback`

## 2. 告警

- [x] 2.1 `operations_outbox`：业务事务内登记；短事务领取、事务外投递、退避重试、终态 dead；待核对发前重查
- [x] 2.2 `operations_delivery`：运营通知逐渠道领取后在事务外发送，成功标记，失败释放
- [x] 2.3 `WebhookVerificationError.missingSignature`；PayPal 先查签名头再查 webhook ID 配置
- [x] 2.4 回调入口 `webhook.rejected` 用 KV 按服务商、阶段、UTC 日合并
- [x] 2.5 jobs `pending_captures` 传 `notify`；web / jobs 事件类型、白名单与文案

## 3. 测试

- [x] 3.1 扣款新旧对照（`capture behaviour is unchanged`，上线前实现与本实现都通过）
- [x] 3.2 入账幂等、账务分流、告警登记与投递、待发表与投递表的并发与重试

## 4. 文档

- [x] 4.1 `docs/05-billing.md`、`docs/bulk-jobs.md`、运营通知运行手册

## 5. 验收与上线

- [x] 5.1 后台「运营通知」渠道修复后，预发发测试告警确认送达主人
- [x] 5.2 预发 PayPal 沙箱：临时错配 webhook ID → 沙箱付款 → 回调被拒 → 定时任务补入账、积分一次；两种告警送达（第 1 轮 PR 版本）
- [ ] 5.4 恢复正确 webhook ID 后，等 PayPal 重投第一轮那笔的回调，核对积分仍只一次（集成测试已覆盖，预发待观察）
- [ ] 5.3 主人确认后合并、生产发版，发版后只读核对 jobs 日志
