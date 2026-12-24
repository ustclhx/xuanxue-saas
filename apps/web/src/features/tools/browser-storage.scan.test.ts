import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

/**
 * 会用到 sessionStorage / localStorage 的源码，以及里面有没有个人填写内容。
 * 有的必须能随退出、会话过期、换账号作废：存进 form-memory.ts 或 unlock-records.ts，不要另开一处。
 */
const KNOWN: Record<string, string> = {
  'features/tools/form-memory.ts': '个人填写内容：排盘出生资料，按账号归属',
  'features/tools/unlock-records.ts': '个人填写内容：解锁离开前的输入，按账号核对、30 分钟到期',
  'features/tools/unlock-return.ts': '只删路由的滚动位置',
  'features/analytics/client.ts': '统计同意',
  'features/auth/auth-client.ts': '上次续期会话的时间',
  'features/credits/daily-notice.tsx': '每日积分提示是否显示过',
  'features/i18n/home-locale.ts': '登录信号、首页语言、退出编号',
  'features/i18n/language-assist.tsx': '语言提示是否关闭过',
  'features/i18n/locale-prompt.tsx': '语言提示是否关闭过',
  'features/i18n/prompt-match.ts': '语言提示是否关闭过',
  'features/routing/asset-recovery.ts': '上次自动刷新的时间、刷新前没取到的脚本地址',
  'features/routing/chunk-reload.ts': '让路由不再自己刷新的标记',
  'features/site/theme.ts': '主题偏好',
}

it('新增的浏览器存储先登记存的是什么；个人填写内容只放在会随账号作废的两处', () => {
  const src = join(import.meta.dirname, '../..')
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => {
      const code = readFileSync(join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      return /\b(?:session|local)Storage\s*(?:\.|\?|\)|$)/m.test(code)
    })
    .map((file) => relative('.', file))
  expect(files.sort(), '在 KNOWN 里登记，或改用 form-memory.ts / unlock-records.ts').toEqual(
    Object.keys(KNOWN).sort(),
  )
})
