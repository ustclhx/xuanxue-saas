# Tasks

> 一个合并请求完成 1–3；4 为验收与上线。负责人：主控（Claude）。

## 1. 发现与告警

- [x] 1.1 `scanUnrecordedPayPalPayments`（只读、每单一次、入队失败重试、本任务内截止）与 jobs `paypal_unrecorded_scan`
- [x] 1.2 回调入口 `webhook.rejected`（签名头判断、KV 当日合并、不经数据库）
- [x] 1.3 运营通知事件与字段（`site`、`reference`、`remoteStatus`、`detectedAt`）

## 2. 测试

- [x] 2.1 发现逻辑集成测试（告警一次、刚判失败、部分退款、各种不告警情形、查询失败与挂起、入队失败、未启用）
- [x] 2.2 回调入口与运营通知单测；扣款、补扣、退款、订单状态路径的代码未改动（diff 核对）且原有测试通过

## 3. 文档

- [x] 3.1 运行手册 `docs/runbooks/paypal-unrecorded.md`；`docs/05-billing.md`、`docs/bulk-jobs.md`、运营通知运行手册、第三方登记表

## 4. 验收与上线

- [ ] 4.1 预发 PayPal 沙箱：两种告警各触发一次，确认送达运维 bot
- [ ] 4.2 主人确认后合并、生产发版，发版后只读核对 jobs 日志
