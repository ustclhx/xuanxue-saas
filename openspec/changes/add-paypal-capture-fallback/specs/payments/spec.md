## MODIFIED Requirements

### Requirement: 一次性付款以回调为准入账
积分包等一次性购买 SHALL 只在平台确认付款成功后发放积分：平台的付款完成回调，或后台向平台查询到的已完成扣款。用户从支付页返回时的主动确认（如 PayPal capture）、后台补 capture、后台补入账与平台回调 MUST 无论先后到达、是否同时到达或重复执行都只入账一次。PayPal 一次性订单的 capture SHALL 在用户回到站点时自动发起，MUST NOT 要求用户再点击确认按钮。

#### Scenario: 返回页先于回调
- **WHEN** 用户从 PayPal 返回触发 capture，随后平台的付款完成回调到达
- **THEN** 积分只发放一次

#### Scenario: 用户关闭返回页
- **WHEN** 用户付款后没有回到站点
- **THEN** 平台回调到达后积分仍正常发放

#### Scenario: 返回页自动 capture
- **WHEN** 用户在 PayPal 批准付款后回到站点的支付返回页
- **THEN** 页面自动发起 capture，页面上没有需要点击的确认按钮

#### Scenario: 回调与后台补入账同时到达
- **WHEN** 付款完成回调与后台补入账同时处理同一笔扣款
- **THEN** 只记一笔付款、只发一次积分

### Requirement: 已批准未扣款订单的补 capture
用户批准 PayPal 一次性订单后，如果没有回到站点完成 capture，系统 SHALL 在后台补 capture。补 capture 与返回页 capture MUST 使用同一幂等标识，重复触发 MUST NOT 产生第二笔扣款。PayPal 已扣款超过 10 分钟而本地仍待付款时，系统 SHALL 按平台扣款结果入账发积分，并发出运营告警；入账失败时 SHALL 保持待付款并告警。订单创建超过 72 小时时，系统 SHALL 先向平台查询一次再判定：已扣款的入账，扣款处理中的继续等待，确认未扣款的标记为失败且 MUST NOT 再补 capture；查询失败时 MUST NOT 标记失败，并 SHALL 告警。同一订单的每种告警 MUST 只发送一次。订单已过期、被取消或无法 capture 时，系统 SHALL 把该购买标记为失败，MUST NOT 发放积分。

#### Scenario: 批准后关闭页面
- **WHEN** 用户在 PayPal 批准付款后直接关闭浏览器，没有回到站点
- **THEN** 系统在后台完成 capture，付款完成回调到达后积分正常发放

#### Scenario: 返回页与后台同时 capture
- **WHEN** 返回页 capture 与后台补 capture 几乎同时发起
- **THEN** PayPal 只产生一笔扣款，积分只发放一次

#### Scenario: 订单从未批准
- **WHEN** 用户打开 PayPal 页面后取消，订单一直未批准
- **THEN** 系统不发起 capture，超时后购买标记为失败，不发放积分

#### Scenario: 已扣款但回调一直没到
- **WHEN** PayPal 已扣款 10 分钟以上，付款回调因验签失败未入账
- **THEN** 后台按 PayPal 的扣款结果入账发放积分一次，并告警一次

#### Scenario: 刚扣款
- **WHEN** 用户刚在返回页完成扣款，回调尚未到达
- **THEN** 后台在 10 分钟内不入账、不告警，等待回调

#### Scenario: 超过 72 小时仍待付款
- **WHEN** 订单创建超过 72 小时，本地仍待付款
- **THEN** 后台先查 PayPal：已扣款则入账，未扣款则标记失败，查不到则保持待付款并告警一次

## ADDED Requirements

### Requirement: 付款回调被拒告警
付款回调带有平台签名头却验签不通过，或在入库前因验签前置条件、验签接口失败而被拒时，系统 SHALL 除记录日志外发出运营告警，告警 MUST NOT 包含请求内容，并 SHALL 按服务商、失败阶段与 UTC 日去重。不带签名头的请求 SHALL 只记录日志。告警失败 MUST NOT 改变回调的应答。

#### Scenario: 回调配置写错
- **WHEN** PayPal 回调因 webhook ID 配置错误连续验签失败
- **THEN** 每天只发一条回调被拒告警，回调仍返回 400

#### Scenario: 扫描请求
- **WHEN** 有人向回调地址发送不带签名头的请求
- **THEN** 返回 400 并记录日志，不发告警
