## ADDED Requirements

### Requirement: 结账、订阅管理、订单确认与退款的旧页换号防护
`checkoutCustomer`、`manageCustomerSubscription`、`confirmCustomerCheckout` 与 `requestCustomerRefund` MUST 在 `withWorkspace` 之前接入 `withAccountUser`，账单页、支付返回页、退款区与解锁卡发起调用时 SHALL 传入页面初始账号 ID。

#### Scenario: 旧账单页换号后点击购买、管理订阅或申请退款
- **WHEN** 账号 A 打开账单页，另一标签页换登账号 B，回到旧账单页点击购买积分包、管理订阅或提交退款
- **THEN** 服务端返回 `409 ACCOUNT_SWITCHED`，页面按初始语言显示账号已切换提示，不为账号 B 创建结账订单、变更订阅或提交退款
