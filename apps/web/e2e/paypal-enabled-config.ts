import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const enabledTemplate = fileURLToPath(new URL('./paypal-enabled-template.ts', import.meta.url))

/** 让 apps/web 读取的模板配置（server/template-config.ts）改用 paypal-enabled-template.ts */
export const paypalEnabledConfig: Plugin = {
  name: 'e2e-paypal-enabled-config',
  enforce: 'pre',
  resolveId(source, importer) {
    if (
      source.endsWith('/template.config.ts') &&
      importer?.endsWith('/apps/web/src/server/template-config.ts')
    )
      return enabledTemplate
  },
}
