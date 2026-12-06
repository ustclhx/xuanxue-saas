// 文案键一致检查（根目录 pnpm check 运行）：各语言（含启用插件的文案目录，与构建读取范围相同）相对英文缺的键，
// 扣除 message-scope.ts 的范围（后台与组件预览按设计回退；工具与内容页按实际开放的路由与发布配置计算）后必须为 0。
// 某语言开放新工具时，该工具缺的键在这里立即报出。
import { describe, expect, it } from 'vitest'
import {
  loadPluginManifests,
  pluginMessageDirs,
  resolveEnabledPlugins,
} from '../../../scripts/plugins/plugins.mjs'
import templateConfig from '../../../template.config.ts'
import { isMessageOutOfScope } from '../src/features/i18n/message-scope.ts'
import { activeLocales, findMissingMessages } from './i18n-project.ts'

describe('文案键与英文一致', () => {
  it('除按设计回退英文的范围外，各语言不缺键', async () => {
    const plugins = resolveEnabledPlugins(templateConfig, await loadPluginManifests())
    const { i18n } = templateConfig
    const missing = findMissingMessages(
      { ...i18n, locales: activeLocales(i18n) },
      undefined,
      pluginMessageDirs(plugins, 'cloudflare'),
    )
    expect(
      missing
        .filter((item) => !isMessageOutOfScope(item))
        .map(
          ({ locale, feature, key }) =>
            `缺文案键：${feature}.json 的 ${key}（${locale} 没有，英文有）。请补上${locale}译文；若该语言按设计不提供这部分，改 apps/web/src/features/i18n/message-scope.ts 并写明原因。`,
        ),
    ).toEqual([])
  })
})
