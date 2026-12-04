import { dbSettingStore } from '@xuanxue/db'
import { getWebRuntime } from '../../server/runtime.ts'
import type { ReadingAvailabilityDeps } from './availability.ts'

/**
 * 公开页面判定详批可用性的依赖：设置经 KV 缓存，`ai_model` 走允许短暂陈旧的连接
 * （docs/01 §5「模型列表」），无访客时不额外唤醒数据库。
 */
export function publicAvailabilityDeps(): ReadingAvailabilityDeps {
  const runtime = getWebRuntime()
  return {
    settings: { store: dbSettingStore(runtime.db), cache: runtime.cache },
    db: runtime.publicDb,
    aiEnv: runtime.ai?.available ? runtime.ai.value.config : null,
  }
}
