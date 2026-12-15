import { createServerFn } from '@tanstack/react-start'
import { log } from '@xuanxue/shared/log'
import { getWebRuntime } from '../../server/runtime.ts'
import { pricingCache } from '../marketing/pricing-cache.server.ts'
import { readPricingCatalog } from '../marketing/pricing-read.ts'
import { withAdminAction } from './action.server.ts'
import { adminMiddleware } from './admin.functions.ts'
import {
  invalidateReadingSettings,
  readingSettingsInput,
  readReadingSettings,
  writeReadingSettings,
} from './settings-readings.ts'

export const getReadingSettings = createServerFn({ method: 'GET' })
  .middleware([adminMiddleware])
  .handler(({ context }) => readReadingSettings(context.db))

export const saveReadingSettings = createServerFn({ method: 'POST' })
  .middleware([adminMiddleware])
  .inputValidator(readingSettingsInput)
  .handler(async ({ context, data }) => {
    await withAdminAction(
      context,
      { name: 'setting.readings.update', input: { readings: data.readings } },
      (scope) => writeReadingSettings(scope, data),
    )
    try {
      await invalidateReadingSettings(getWebRuntime().cache)
      // 公开定价页的详批价格读缓存目录（项目附加数据）：事务提交后从业务库重读并写入共享缓存，
      // 约 10 秒后再确认写一次，避免继续展示修改前的开放状态与积分
      await pricingCache.refreshAfterSave(getWebRuntime(), (started) =>
        readPricingCatalog(context.db, started),
      )
    } catch (error) {
      log.error('admin.reading_settings_cache_invalidation_failed', {
        error,
        actorUserId: context.admin.id,
      })
      return { ok: false as const }
    }
    return { ok: true as const }
  })
