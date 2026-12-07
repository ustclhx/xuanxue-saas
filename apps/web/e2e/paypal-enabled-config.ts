import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import config from '../../../template.config.ts'

// 随仓库发布的配置关闭了 PayPal（商户账户被限制）。本地 e2e 的离线支付夹具按 PayPal 一次性订单建模，
// 这里只在 e2e 的 dev 服务器里把 PayPal 加回启用列表，不改发布配置；发布配置的行为由 paypal-disabled.test.ts 覆盖。
export default {
  ...config,
  billing: { ...config.billing, providers: ['stripe', 'paypal'] },
} satisfies typeof config

/** 让 apps/web 读取的模板配置（server/template-config.ts）改用本文件 */
export const paypalEnabledConfig: Plugin = {
  name: 'e2e-paypal-enabled-config',
  enforce: 'pre',
  resolveId(source, importer) {
    if (
      source.endsWith('/template.config.ts') &&
      importer?.endsWith('/apps/web/src/server/template-config.ts')
    )
      return fileURLToPath(import.meta.url)
  },
}
