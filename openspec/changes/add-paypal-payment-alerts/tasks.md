# Tasks

> 一个合并请求完成 1–3；4 为验收与上线。负责人：主控（Claude）。

## 1. 发现与告警

- [x] 1.1 `scanUnrecordedPayPalPayments`（只读；审计表记每单进度、按订单加锁；失败订单查一次、待付款轮流查；整轮预算）与 jobs `paypal_unrecorded_scan`（扫描专用 provider 带请求截止，失败单独记录）
- [x] 1.2 回调入口 `webhook.rejected`（签名头判断；含服务商未配置；本实例记录加 KV 占位合并、有上限、不经数据库；应答之后执行）
- [x] 1.4 运营通知投递按渠道加锁领取、事务外发送
- [x] 1.3 运营通知事件与字段（`site`、`reference`、`remoteStatus`、`detectedAt`）

## 2. 测试

- [x] 2.1 发现逻辑集成测试（告警一次、刚判失败、部分退款、各种不告警情形、查询失败与挂起、入队失败、未启用）
- [x] 2.2 回调入口与运营通知单测；扣款、补扣、退款、订单状态路径的代码未改动（diff 核对）且原有测试通过

## 3. 文档

- [x] 3.1 运行手册 `docs/runbooks/paypal-unrecorded.md`；`docs/05-billing.md`、`docs/bulk-jobs.md`、运营通知运行手册、第三方登记表

## 4. 验收与上线

- [x] 4.1 预发 PayPal 沙箱：两种告警各触发一次，确认送达运维 bot
- [ ] 4.2 主人确认后合并、生产发版，发版后只读核对 jobs 日志
