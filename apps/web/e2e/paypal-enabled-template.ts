import config from '../../../template.config.ts'

// 随仓库发布的配置关闭了 PayPal（商户账户被限制）。本地 e2e 的离线支付夹具按 PayPal 一次性订单建模，
// 只在 e2e 的 dev 服务器里把 PayPal 加回启用列表，不改发布配置；发布配置的行为由 paypal-disabled.test.ts 覆盖。
// 本文件会进入浏览器端（服务端与客户端读同一份配置，避免水合不一致），不得引入 Node 模块。
export default {
  ...config,
  billing: { ...config.billing, providers: ['stripe', 'paypal'] },
} satisfies typeof config
