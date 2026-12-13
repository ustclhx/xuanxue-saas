import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { baseLocale, type Locale, overwriteGetLocale } from '../../paraglide/runtime.js'
import { testLocale } from '../i18n/test-locales.ts'
import { DeletionSection } from './deletion-section.tsx'

vi.mock('./deletion.functions.ts', () => ({ removeAccount: vi.fn(), removeWorkspace: vi.fn() }))
vi.mock('../auth/auth-client.ts', () => ({ signOut: vi.fn() }))

afterEach(() => overwriteGetLocale(() => baseLocale))

/** 退款说明与「联系客服」链接连成一句：英文链接大写开头、前面有空格；中文、日文句号后不留空格 */
function supportSentence(locale: Locale) {
  overwriteGetLocale(() => locale)
  const html = renderToStaticMarkup(
    <DeletionSection
      accountUserId="user-a"
      supportEmail="help@example.com"
      refundReminder={{ eligibleCount: 1, pendingCount: 0, billingHref: '/app/x/billing' }}
    />,
  )
  return html.replace(/<[^>]+>/g, '|')
}

describe('deletion support link reads as one sentence', () => {
  it.each([
    ['en', 'you provided. |Contact support| before deleting', 'pending requests. |Review billing'],
    ['es', 'que indicaste. |Contacta a soporte| antes de eliminar', 'pendientes. |Revisar'],
    ['ko', '삭제하기 전에 |고객 지원팀에 문의|하시기 바랍니다.', '있습니다. |결제 및'],
    ['ja', '削除の前に|サポートにお問い合わせください|。', 'あります。|お支払いと'],
    ['zh-Hans', '请在删除前|联系客服|。', '待处理。|查看账单'],
    ['zh-Hant', '請在刪除前|聯絡客服|。', '待處理。|查看帳單'],
  ] as const)('%s', (locale, support, reminder) => {
    const text = supportSentence(testLocale(locale))
    expect(text).toContain(support)
    expect(text).toContain(reminder)
  })
})
