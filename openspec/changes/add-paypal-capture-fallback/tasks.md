# Tasks

> 一个合并请求完成 1–4；5 为验收与上线。负责人：主控（Claude）。

## 1. 补入账与 72 小时

- [x] 1.1 `OrderSnapshot.capture`（编号、原始状态、扣款时间），PayPal 订单快照填写
- [x] 1.2 `runPendingCaptures`：已扣款满 10 分钟补入账（同源快照、取锁后判定、同事务审计）；按扣款原始状态分流；只有平台明确未扣款才判失败（404、认证失败、超时一律视为未知）；出错行刷新轮转时间
- [x] 1.4 PayPal 读请求与取令牌 15 秒截止（扣款请求不变）
- [x] 1.3 `payment.recovered` / `payment.unrecorded`：待发记录随业务事务持久化，`enqueueOperationOnce` 加锁入队、失败下一轮补投；未入账记录在空间锁内复查后只写一次

## 2. 回调被拒告警

- [x] 2.1 `WebhookVerificationError.missingSignature`（PayPal 缺传输头、Stripe 缺签名头）
- [x] 2.2 回调入口对验签失败与入库前失败经 `enqueueOperationOnce` 投 `webhook.rejected`，按服务商、阶段、UTC 日只入队一次；缺签名头只记日志；PayPal 先查签名头再查 webhook ID 配置
- [x] 2.3 运营通知投递按「渠道 + 事件」加锁，重复消息并发也只发一次

## 3. 告警接线

- [x] 3.1 jobs `pending_captures` 传 `notify` 接 events 队列；web / jobs 事件类型、白名单与文案增加三个事件

## 4. 测试与文档

- [x] 4.1 集成测试：定时任务先到、回调先到、读平台期间回调提交、同时到、重复跑、宽限、72 小时各分支、查询失败、入账失败；单测：回调告警去重、缺签名头、白名单、jobs 接线
- [x] 4.2 `docs/05-billing.md`、`docs/bulk-jobs.md`、`docs/runbooks/operations-notifications.md`

## 5. 验收与上线

- [x] 5.1 后台「运营通知」渠道修复后，预发发测试告警确认送达主人
- [x] 5.2 预发 PayPal 沙箱：临时错配 webhook ID → 沙箱付款 → 回调被拒 → 定时任务补入账、积分一次；两种告警送达（第 1 轮 PR 版本）
- [ ] 5.4 恢复正确 webhook ID 后，等 PayPal 重投第一轮那笔的回调，核对积分仍只一次（集成测试已覆盖，预发待观察）
- [ ] 5.3 主人确认后合并、生产发版，发版后只读核对 jobs 日志
