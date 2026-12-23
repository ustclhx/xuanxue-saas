import { useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { type Locale, locales, localizeUrl } from '../../paraglide/runtime.js'
import { pageAccountId } from '../auth/page-account.ts'
import { leaveTo } from '../routing/chunk-reload.ts'
import { isAppAreaPath } from './app-area.ts'
import { usePageLocale } from './page-locale.ts'
import { saveLanguagePreference } from './preference.functions.ts'
import { rememberLocale } from './preference.ts'
import { rememberPromptChoice } from './prompt-match.ts'
import { switchLocalePath } from './switch-path.ts'

/** 切换语言：保存账号语言、记住本设备选择，再整页导航到目标语言的同一页面 */
export function useLocaleSwitch() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 提示按本页语言显示，不随另一标签页改掉的共用语言 Cookie 变（page-locale.ts）
  const pageLocale = usePageLocale()
  async function select(next: Locale) {
    setBusy(true)
    setError(null)
    try {
      const accountUserId = pageAccountId()
      const result = await saveLanguagePreference({
        data: { locale: next, ...(accountUserId && { accountUserId }) },
      })
      if (!result.ok) {
        // 会话失效、封禁或另一标签页换了账号：账号语言没改，本设备的语言记录也不动，页面保持原语言
        setError(
          result.code === 'SESSION_REQUIRED'
            ? m.account_errors_session_required({}, { locale: pageLocale })
            : result.code === 'USER_BANNED'
              ? m.account_errors_user_banned({}, { locale: pageLocale })
              : m.account_errors_account_switched({}, { locale: pageLocale }),
        )
        setBusy(false)
        return
      }
      rememberLocale(next)
      // 手动选过语言后不再出现语言建议提示
      rememberPromptChoice()
      // 完整导航让账号语言、SSR 与客户端同时刷新；营销页始终以目的 URL 为准。
      // 工具页各语言路径不同，先按注册表换成目标语言的页面，再加语言前缀
      if (isAppAreaPath(window.location.pathname)) leaveTo(window.location.href)
      else {
        const url = new URL(window.location.href)
        url.pathname = encodeURI(switchLocalePath(url.pathname, next, locales))
        leaveTo(localizeUrl(url, { locale: next }).href)
      }
    } catch {
      setError(m.i18n_save_failed({}, { locale: pageLocale }))
      setBusy(false)
    }
  }
  return { busy, error, select }
}
