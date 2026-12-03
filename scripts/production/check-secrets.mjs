import { isMain } from '../lib/is-main.mjs'
import { checkSecrets } from '../staging/check-secrets.mjs'

export function checkProductionSecrets(options = {}) {
  return checkSecrets({ ...options, environment: 'production' })
}

if (isMain(import.meta.url)) {
  process.exitCode = await checkProductionSecrets()
}
