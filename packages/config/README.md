# 运行时配置

Cloudflare 默认入口保持 `envSchema` / `loadEnv`：必须提供 HYPERDRIVE，app 可扩展绑定 schema，绑定保留原引用。三层配置仍分别属于模板代码、数据库 setting 和运行时密钥。

`billing.enabled`、`credits.enabled`、`marketing.enabled` 和 `i18n.enabled` 是模板开关，默认均为 `true`，只能通过代码修改后重新部署。关闭开关保留该模块其他字段的值；营销子功能仍由既有 `features` 字段控制，单语言使用 `i18n.defaultLocale`，关闭 i18n 不会改写语言列表。

`billing.appId` 写入 Stripe 结账元数据，并用来忽略同一 Stripe 账户下明确属于别的项目的付款通知，配置函数默认 `null`（不忽略任何通知）。启用计费的项目须在根配置设置自己的标识。`billing.statementSuffix`（订阅付款的卡账单站名，只用于 Stripe 价格同步新建的订阅商品）默认 `null`，多个站共用 Stripe 账户时才设，见 [计费](../../docs/05-billing.md#stripe-实现要点)。见 [模板配置](../../docs/02-project-structure.md#3-配置体系)。

计费启用要求积分启用；任一 AI 模态启用要求计费和积分同时启用，沿用现有套餐授权与积分结算，不建立替代额度。可以在 AI 全关时单独保留积分并关闭计费。团队工具全关组合应同时关闭三个 AI 模态；认证、空间和邮件配置继续独立生效。关闭计费不要求支付模式或支付凭据，也不应触发计费套餐 seed；入口、任务和 seed 接线由应用负责，不能仅清空 `billing.providers` 来关闭计费。现有显式 `_FILE` 错误规则仍适用。

`sites` 是站点注册表（东方站 / 西方站）：每种语言恰好属于一个站点，站点默认语言属于本站且 `i18n.defaultLocale` 必须是某个站点的默认语言；东方站 `defaultLocale: null` 表示没有无前缀地址。未配置时全部语言属于西方站（`app.url` 的域名）。URL 语言前缀用 `localeUrlSegment`（小写语言 id）。

禁止把配置对象序列化到前端或健康响应；只在服务器显式挑选公开 UI 字段。密钥不得放入 VITE_* 或构建缓存。

验证：`pnpm --filter @xuanxue/config test`、`pnpm --filter @xuanxue/config typecheck`。
