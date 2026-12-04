# Design

主人约束（2026-12-03 第 3 轮减法）：扫描单独一个定时触发、彻底不碰补扣；每天把近 35 天未入账的 PayPal 订单查一遍；同一订单一天最多一条；回调被拒每天每类最多一条（接受多实例偶尔多一条）。

## D1 单独的每日触发

新增 jobs 触发 `30 5 * * *`（核心任务 `paypal-unrecorded-scan`），production 与 staging 都加在各自档位之后，Node 调度同样注册。与十分钟组的补扣款不在同一次调用：补扣款的代码、令牌缓存、候选、名额与时限都不受影响。账号为 Workers Paid（每账号 1000 个 Cron 触发器；加入后 production 6 个、staging 5 个）。模板以后同步过来的每日告警渠道心跳不再占新触发，挂在已有的每日维护触发 `0 3 * * *`（UTC 03:00）上执行。

## D2 只读扫描

扫描专用 provider：同一配置，令牌缓存键加前缀 `paypal-unrecorded-scan:`，`fetch` 对每个 PayPal 请求（含取令牌）设 10 秒 `AbortSignal.timeout`，共用的请求与取令牌代码不改。候选为近 35 天创建、满 20 分钟、本地仍待付款或已判失败的 PayPal 购买，按创建时间逐个 `getOrder`。整轮 10 分钟预算（定时触发每次最长 15 分钟）覆盖本任务的数据库读写、PayPal 查询与入队：每一步只在剩余预算内等待，用完即停（跨过预算返回的查询不再发送），记为未查完后正常结束；准备阶段出错同样记为未查完、不抛错。没查到的第二天再查（不轮转，仍从最早的订单开始，这是本轮减法的取舍）。扣款 `COMPLETED` / `PARTIALLY_REFUNDED` 且满 10 分钟、复查本地仍待付款或失败才告警。不写订单（状态与 `updated_at` 都不动），不入账，不发起任何写请求。查询或入队失败、预算用完只记日志，不影响其他任务。

## D3 每单每天最多一条

投递标识 `sourceId` 为「本站订单 ID:UTC 日期」，运营通知按「事件 + sourceId」去重，所以同一订单同一天只送一次、第二天照常送达；本站订单 ID 另作 `orderId` 字段供后台核对。入队成功后写审计 `billing.paypal.unrecorded_alerted`（含完整 PayPal 订单号、`planPriceId`）；同一订单当天（UTC）已有这条就跳过、也不查询。入队失败不写，下一次运行再试。没有中间状态与轮转；仍未处理的订单第二天再提醒，直到入账或超出 35 天。每天只运行一次，同一天重复告警只在同一天手动重跑等情况下出现。

## D4 回调被拒告警

在 HTTP 入口判断：请求带平台签名头（PayPal `paypal-transmission-sig`、Stripe `Stripe-Signature`）且在入库前被拒——验签失败、其他入库前异常、或服务商未配置（适配器不存在时原样返回 503）——时发 `webhook.rejected`，sourceId 为 `<服务商>:<verify|intake|unconfigured>:<UTC 日>`。签名头可以伪造，告警文案写明「未经核实」。合并不依赖数据库：本实例记录与 KV 记号，入队前先占位，入队失败撤销占位、下次被拒重试；多实例或 KV 读到旧值时偶尔多一条。告警放在应答之后（`waitUntil`），应答不变。不带签名头的请求只记日志。

## D5 告警内容与处理

运营通知消息新增可选字段 `orderId`、`site`、`reference`（PayPal 订单号末 6 位）、`remoteStatus`、`detectedAt`、`pack`、`credits`、`expiryDays`；正文另有本站订单 ID 与空间 ID。不含邮箱、姓名、支付账号。运行手册 `docs/runbooks/paypal-unrecorded.md` 给出后台核对步骤、按订单金额对照价格表查积分数与有效期的办法、两种补救方式与边界。运营通知投递沿用现有逻辑（同一事件极少数情况下可能重复一条）。
