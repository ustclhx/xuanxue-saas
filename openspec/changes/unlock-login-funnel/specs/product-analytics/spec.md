## MODIFIED Requirements

### Requirement: 统一事件字典与属性
前后端 SHALL 使用同一事件字典：`page_view`、`sign_up`、`upload`、`generate_start`、`generate_success`、`generate_fail`、`paywall_view`、`checkout_start`、`payment_success`、`annual_entry_click`、`sample_report_open`。每个事件 MUST 携带 `source`、`landing_path`、`locale`、`plan`、`device`、`entry`，无值时 MUST 为显式缺省值 `(none)`。`entry` 为 `unlock` 表示该事件属于「未登录访客点解锁 → 注册 → 回跳生成」这条路径：未登录点解锁的 `unlock_click`、回跳地址带有效详批解锁令牌的 `sign_up`、登录回跳后自动生成、且报告保存状态明确为完成（ready）的 `generate_success`（部分正文、截断、出错或读不到保存状态都不计成功）。

#### Scenario: 属性缺省
- **WHEN** 未选择套餐的访客浏览页面
- **THEN** 事件的 `plan` 与 `entry` 为 `(none)`，其余属性有值则填

#### Scenario: 从解锁来的注册
- **WHEN** 访客从解锁登录页用 Google 或邮箱验证码完成新注册
- **THEN** 服务端上报的 `sign_up` 带 `entry=unlock`

#### Scenario: AI 对话的生成
- **WHEN** 用户在 AI 对话中得到回复
- **THEN** `generate_success` 的 `entry` 为 `(none)`
