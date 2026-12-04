import type { EmailLocale } from './locale.ts'
import { readingSummaryCopy } from './reading-summary.ts'

/** 各模板的输入（必须可 JSON 序列化：3.2 会把它放进 EMAIL_QUEUE 消息）。 */
export interface EmailTemplateProps {
  'waitlist-invitation': { readonly url: string }
  'newsletter-confirmation': { readonly url: string }
  newsletter: { readonly subject: string; readonly body: string; readonly unsubscribeUrl: string }

  'refund-update': {
    readonly status: 'approved' | 'rejected' | 'refunded'
    /** 已按币种与收件人语言格式化的退款金额（如 `NT$65`、`₩2,800`、`$1.99`），null 表示未定额 */
    readonly amount: string | null
    readonly note: string
    readonly supportEmail: string
    /**
     * 旧格式消息（整数最小单位 + 写死的 USD 标签）的原始金额：旧生产者对所有币种都标 USD，标签不可信，
     * 由消费端按退款通知键查原订单币种换算后填入 `amount`（apps/jobs queues/email.ts）；新消息没有这个字段
     */
    readonly legacyAmountMinor?: number
  }

  /** 付费详批生成完成，附报告链接 */
  'reading-ready': { readonly url: string; readonly title?: string | undefined }
  'reading-summary': {
    readonly name: string
    readonly subject: string
    readonly paragraphs: readonly string[]
    readonly resultUrl: string
    readonly unlockUrl: string
    readonly unsubscribeUrl: string
    readonly disclaimer: string
  }

  /** 注册后的邮箱验证 */
  'verify-email': { readonly url: string }
  /** 邮箱验证码（emailOTP 插件），用途决定文案 */
  otp: { readonly otp: string; readonly purpose: OtpPurpose; readonly expiresInMinutes: number }
  /** 后台敏感操作的重新验证码（@xuanxue/auth admin-step-up.ts） */
  'admin-step-up-code': { readonly otp: string; readonly expiresInMinutes: number }
  /** 魔法链接登录 */
  'magic-link': { readonly url: string; readonly expiresInMinutes: number }
  /** 找回密码 */
  'reset-password': { readonly url: string; readonly expiresInMinutes: number }
  /** 团队空间邀请 */
  'workspace-invitation': {
    readonly url: string
    readonly workspaceName: string
    readonly inviterName: string
    readonly role: InvitationRole
    readonly expiresInDays: number
  }
}

export type EmailTemplateName = keyof EmailTemplateProps

/** 与 Better Auth emailOTP 插件 `sendVerificationOTP` 的 `type` 一致 */
export type OtpPurpose = 'sign-in' | 'email-verification' | 'forget-password'
/** 自定义团队后端支持的邀请角色 */
export type InvitationRole = 'owner' | 'admin' | 'member'

/** 所有模板共用的上下文 */
export interface CopyContext {
  readonly appName: string
  /** 收件人称呼；缺省时使用通用问候 */
  readonly recipientName?: string | undefined
}

/** 一封邮件的文案；渲染时由统一布局（templates/layout.tsx）排版。 */
export interface EmailCopy {
  readonly subject: string
  /** 收件箱列表中显示的预览文字 */
  readonly preview: string
  readonly heading: string
  readonly greeting: string
  readonly paragraphs: readonly string[]
  /** 按钮；有按钮时同时显示可复制的链接 */
  readonly action?: { readonly label: string; readonly url: string }
  readonly links?: readonly { readonly label: string; readonly url: string }[]
  /** 验证码 */
  readonly code?: string
  /** 按钮无法点击时的提示 */
  readonly linkHint: string
  /** 页脚：非本人操作时的说明 */
  readonly footer: string
}

type CopyBuilders = {
  readonly [N in EmailTemplateName]: (props: EmailTemplateProps[N], ctx: CopyContext) => EmailCopy
}

const minutesEn = (n: number) => (n === 1 ? '1 minute' : `${n} minutes`)
const daysEn = (n: number) => (n === 1 ? '1 day' : `${n} days`)

const en: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('en', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `You are invited to ${appName}`,
    preview: 'Your registration invitation is ready.',
    heading: 'You are invited',
    greeting: greetingEn(recipientName),
    paragraphs: [
      'Use this link to create your account, even while registration is closed. This invitation expires in 7 days.',
    ],
    action: { label: 'Create account', url },
    linkHint: 'Copy this link if the button does not work:',
    footer: 'If you did not join the waitlist, ignore this email.',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `Confirm your ${appName} subscription`,
    preview: 'Confirm to receive our newsletter.',
    heading: 'Confirm your subscription',
    greeting: greetingEn(recipientName),
    paragraphs: [
      'Click below to subscribe. You will only receive newsletters after confirming. This link expires in 24 hours.',
    ],
    action: { label: 'Confirm subscription', url },
    linkHint: 'Copy this link if the button does not work:',
    footer: 'If you did not subscribe, ignore this email.',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingEn(recipientName),
    paragraphs: [body],
    action: { label: 'Unsubscribe', url: unsubscribeUrl },
    linkHint: 'You can unsubscribe with this link:',
    footer: 'You received this email because you confirmed your subscription.',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: {
      approved: `Your ${appName} refund request was approved`,
      rejected: `Your ${appName} refund request was declined`,
      refunded: `Your ${appName} refund is complete`,
    }[status],
    preview: {
      approved: 'Your request was approved. Your refund has yet to be confirmed.',
      rejected: 'Your refund request was declined.',
      refunded: 'Your refund has been confirmed.',
    }[status],
    heading: 'Refund request update',
    greeting: greetingEn(recipientName),
    paragraphs: [
      status === 'approved'
        ? 'Your request was approved. The refund is not yet confirmed by the payment provider.'
        : status === 'refunded'
          ? 'The payment provider has confirmed your refund.'
          : 'Your refund request was rejected.',
      ...(amount === null ? [] : [`Amount: ${amount}.`]),
      ...(note ? [note] : []),
      `For help, contact ${supportEmail}.`,
    ],
    linkHint: '',
    footer: 'This update remains available by email if you have deleted your account.',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `Your ${appName} full reading is ready`,
    preview: 'Your full reading has been saved to your account.',
    heading: title ?? 'Your full reading is ready',
    greeting: greetingEn(recipientName),
    paragraphs: [
      'Your full reading has been generated and saved to your account. You can reopen it at any time from any device after signing in.',
      'This reading is for reference and self-reflection only. It is not medical, legal or investment advice.',
    ],
    action: { label: 'Open my reading', url },
    linkHint: 'If the button does not work, copy and paste this link into your browser:',
    footer: `You received this email because you unlocked a reading on ${appName}.`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `Verify your email for ${appName}`,
    preview: `Confirm your email address to finish setting up your ${appName} account.`,
    heading: 'Verify your email',
    greeting: greetingEn(recipientName),
    paragraphs: [
      `Thanks for signing up for ${appName}. Please confirm your email address by clicking the button below.`,
    ],
    action: { label: 'Verify email', url },
    linkHint: 'If the button does not work, copy and paste this link into your browser:',
    footer: `If you did not create a ${appName} account, you can safely ignore this email.`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `sign in to ${appName}`,
      'email-verification': `verify your email for ${appName}`,
      'forget-password': `reset your ${appName} password`,
    }[purpose]
    return {
      subject: `${otp} is your ${appName} verification code`,
      preview: `Use this code to ${purposeText}.`,
      heading: 'Your verification code',
      greeting: greetingEn(recipientName),
      paragraphs: [
        `Use the code below to ${purposeText}. It expires in ${minutesEn(expiresInMinutes)}.`,
      ],
      code: otp,
      linkHint: '',
      footer:
        'Never share this code with anyone. If you did not request it, you can ignore this email.',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${otp} is your ${appName} admin verification code`,
    preview: 'Confirm it is you before a sensitive admin action.',
    heading: 'Confirm a sensitive admin action',
    greeting: greetingEn(recipientName),
    paragraphs: [
      `Someone signed in as you in the ${appName} admin console is about to perform a sensitive action. Enter the code below to confirm it is you. It expires in ${minutesEn(expiresInMinutes)} and works only in the browser session that requested it.`,
    ],
    code: otp,
    linkHint: '',
    footer:
      'Never share this code. If you did not request it, someone may be using your admin session: sign out of all sessions and change your password.',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `Sign in to ${appName}`,
    preview: `Your sign-in link for ${appName}.`,
    heading: `Sign in to ${appName}`,
    greeting: greetingEn(recipientName),
    paragraphs: [
      `Click the button below to sign in. This link expires in ${minutesEn(expiresInMinutes)} and can only be used once.`,
    ],
    action: { label: 'Sign in', url },
    linkHint: 'If the button does not work, copy and paste this link into your browser:',
    footer: 'If you did not request this link, you can safely ignore this email.',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `Reset your ${appName} password`,
    preview: `Follow this link to choose a new password for ${appName}.`,
    heading: 'Reset your password',
    greeting: greetingEn(recipientName),
    paragraphs: [
      `We received a request to reset the password for your ${appName} account. Click the button below to choose a new password. This link expires in ${minutesEn(expiresInMinutes)}.`,
    ],
    action: { label: 'Reset password', url },
    linkHint: 'If the button does not work, copy and paste this link into your browser:',
    footer:
      'If you did not request a password reset, you can ignore this email; your password will not change.',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName} invited you to join ${workspaceName} on ${appName}`,
    preview: `Join the ${workspaceName} workspace on ${appName}.`,
    heading: `Join ${workspaceName}`,
    greeting: greetingEn(recipientName),
    paragraphs: [
      `${inviterName} has invited you to join the ${workspaceName} workspace on ${appName} as ${{ owner: 'an owner', admin: 'an admin', member: 'a member' }[role]}.`,
      `This invitation expires in ${daysEn(expiresInDays)}.`,
    ],
    action: { label: 'Accept invitation', url },
    linkHint: 'If the button does not work, copy and paste this link into your browser:',
    footer: 'If you were not expecting this invitation, you can ignore this email.',
  }),
}

const zhHant: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('zh-Hant', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `邀請你註冊 ${appName}`,
    preview: '你的註冊邀請已就緒。',
    heading: '註冊邀請',
    greeting: greetingZh(recipientName),
    paragraphs: ['即使註冊尚未開放，你也可以透過此連結建立帳號。邀請 7 天內有效。'],
    action: { label: '建立帳號', url },
    linkHint: '如果按鈕無法點選，請複製此連結：',
    footer: '如果你沒有加入等候名單，請忽略這封郵件。',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `確認訂閱 ${appName} 通訊`,
    preview: '確認後才能收到郵件通訊。',
    heading: '確認訂閱',
    greeting: greetingZh(recipientName),
    paragraphs: ['請點選下方按鈕確認訂閱。確認後才會收到通訊郵件。連結 24 小時內有效。'],
    action: { label: '確認訂閱', url },
    linkHint: '如果按鈕無法點選，請複製此連結：',
    footer: '如果你沒有訂閱，請忽略這封郵件。',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingZh(recipientName),
    paragraphs: [body],
    action: { label: '退訂', url: unsubscribeUrl },
    linkHint: '你可以透過此連結退訂：',
    footer: '你收到此郵件是因為已確認訂閱。',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: `${appName} 退款申請：${{ approved: '已批准', rejected: '已駁回', refunded: '已退款' }[status]}`,
    preview: `退款申請${{ approved: '已批准，待平台確認', rejected: '已駁回', refunded: '已由平台確認退款' }[status]}。`,
    heading: '退款申請進度',
    greeting: greetingZh(recipientName),
    paragraphs: [
      status === 'approved'
        ? '申請已批准，退款尚待付款平台確認。'
        : status === 'refunded'
          ? '付款平台已確認退款。'
          : '退款申請已駁回。',
      ...(amount === null ? [] : [`金額：${amount}。`]),
      ...(note ? [note] : []),
      `如需協助，請聯絡 ${supportEmail}。`,
    ],
    linkHint: '',
    footer: '刪除帳號後，退款結果仍會傳送至申請時儲存的聯絡電子郵件。',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `你的 ${appName} 完整分析已完成`,
    preview: '完整分析已儲存在你的帳號中。',
    heading: title ?? '完整分析已完成',
    greeting: greetingZh(recipientName),
    paragraphs: [
      '你的完整分析已生成並儲存在帳號中，登入後可隨時在任何裝置重新開啟。',
      '本報告僅供參考與自我探索，不構成醫療、法律或投資建議。',
    ],
    action: { label: '查看我的報告', url },
    linkHint: '如果按鈕無法點選，請將以下連結複製到瀏覽器中開啟：',
    footer: `你收到這封郵件，是因為你在 ${appName} 解鎖了一份完整分析。`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `驗證你的 ${appName} 電子郵件`,
    preview: `確認電子郵件地址，完成 ${appName} 帳號註冊。`,
    heading: '驗證你的電子郵件',
    greeting: greetingZh(recipientName),
    paragraphs: [`感謝註冊 ${appName}。請點選下方按鈕確認你的電子郵件地址。`],
    action: { label: '驗證電子郵件', url },
    linkHint: '如果按鈕無法點選，請將以下連結複製到瀏覽器中開啟：',
    footer: `如果你沒有註冊 ${appName} 帳號，請忽略這封郵件。`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `登入 ${appName}`,
      'email-verification': `驗證你的 ${appName} 電子郵件`,
      'forget-password': `重設 ${appName} 密碼`,
    }[purpose]
    return {
      subject: `${otp} 是你的 ${appName} 驗證碼`,
      preview: `使用此驗證碼${purposeText}。`,
      heading: '你的驗證碼',
      greeting: greetingZh(recipientName),
      paragraphs: [`請使用以下驗證碼${purposeText}，驗證碼 ${expiresInMinutes} 分鐘內有效。`],
      code: otp,
      linkHint: '',
      footer: '請勿將驗證碼告訴任何人。如果這不是你本人的操作，請忽略這封郵件。',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${otp} 是你的 ${appName} 後台操作驗證碼`,
    preview: '執行敏感後台操作前，請確認是你本人。',
    heading: '確認敏感後台操作',
    greeting: greetingZh(recipientName),
    paragraphs: [
      `有人以你的身分在 ${appName} 後台準備執行敏感操作。請輸入以下驗證碼確認是你本人。驗證碼 ${expiresInMinutes} 分鐘內有效，只能在申請它的瀏覽器工作階段中使用。`,
    ],
    code: otp,
    linkHint: '',
    footer:
      '請勿將驗證碼告訴任何人。如果這不是你本人的操作，你的後台工作階段可能已遭盜用：請登出所有工作階段並修改密碼。',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `登入 ${appName}`,
    preview: `你的 ${appName} 登入連結。`,
    heading: `登入 ${appName}`,
    greeting: greetingZh(recipientName),
    paragraphs: [`點選下方按鈕即可登入。連結 ${expiresInMinutes} 分鐘內有效，且只能使用一次。`],
    action: { label: '登入', url },
    linkHint: '如果按鈕無法點選，請將以下連結複製到瀏覽器中開啟：',
    footer: '如果這不是你本人的操作，請忽略這封郵件。',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `重設你的 ${appName} 密碼`,
    preview: `透過此連結為 ${appName} 帳號設定新密碼。`,
    heading: '重設密碼',
    greeting: greetingZh(recipientName),
    paragraphs: [
      `我們收到了重設你 ${appName} 帳號密碼的請求。請點選下方按鈕設定新密碼，連結 ${expiresInMinutes} 分鐘內有效。`,
    ],
    action: { label: '重設密碼', url },
    linkHint: '如果按鈕無法點選，請將以下連結複製到瀏覽器中開啟：',
    footer: '如果這不是你本人的操作，請忽略這封郵件，你的密碼不會改變。',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName} 邀請你加入 ${appName} 上的 ${workspaceName}`,
    preview: `加入 ${appName} 上的 ${workspaceName} 空間。`,
    heading: `加入 ${workspaceName}`,
    greeting: greetingZh(recipientName),
    paragraphs: [
      `${inviterName} 邀請你以${{ owner: '所有者', admin: '管理員', member: '成員' }[role]}身份加入 ${appName} 上的 ${workspaceName} 空間。`,
      `邀請 ${expiresInDays} 天內有效。`,
    ],
    action: { label: '接受邀請', url },
    linkHint: '如果按鈕無法點選，請將以下連結複製到瀏覽器中開啟：',
    footer: '如果你不認識邀請人，請忽略這封郵件。',
  }),
}

const zhHans: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('zh-Hans', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `邀请你注册 ${appName}`,
    preview: '你的注册邀请已就绪。',
    heading: '注册邀请',
    greeting: greetingZh(recipientName),
    paragraphs: ['即使注册尚未开放，你也可以透过此链接建立账号。邀请 7 天内有效。'],
    action: { label: '建立账号', url },
    linkHint: '如果按钮无法点选，请复制此链接：',
    footer: '如果你没有加入等候名单，请忽略这封邮件。',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `确认订阅 ${appName} 通讯`,
    preview: '确认后才能收到邮件通讯。',
    heading: '确认订阅',
    greeting: greetingZh(recipientName),
    paragraphs: ['请点选下方按钮确认订阅。确认后才会收到通讯邮件。链接 24 小时内有效。'],
    action: { label: '确认订阅', url },
    linkHint: '如果按钮无法点选，请复制此链接：',
    footer: '如果你没有订阅，请忽略这封邮件。',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingZh(recipientName),
    paragraphs: [body],
    action: { label: '退订', url: unsubscribeUrl },
    linkHint: '你可以透过此链接退订：',
    footer: '你收到此邮件是因为已确认订阅。',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: `${appName} 退款申请：${{ approved: '已批准', rejected: '已驳回', refunded: '已退款' }[status]}`,
    preview: `退款申请${{ approved: '已批准，待平台确认', rejected: '已驳回', refunded: '已由平台确认退款' }[status]}。`,
    heading: '退款申请进度',
    greeting: greetingZh(recipientName),
    paragraphs: [
      status === 'approved'
        ? '申请已批准，退款尚待付款平台确认。'
        : status === 'refunded'
          ? '付款平台已确认退款。'
          : '退款申请已驳回。',
      ...(amount === null ? [] : [`金额：${amount}。`]),
      ...(note ? [note] : []),
      `如需协助，请联络 ${supportEmail}。`,
    ],
    linkHint: '',
    footer: '删除账号后，退款结果仍会发送至申请时存储的联络电子邮件。',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `你的 ${appName} 完整分析已完成`,
    preview: '完整分析已存储在你的账号中。',
    heading: title ?? '完整分析已完成',
    greeting: greetingZh(recipientName),
    paragraphs: [
      '你的完整分析已生成并存储在账号中，登录后可随时在任何装置重新打开。',
      '本报告仅供参考与自我探索，不构成医疗、法律或投资建议。',
    ],
    action: { label: '查看我的报告', url },
    linkHint: '如果按钮无法点选，请将以下链接复制到浏览器中打开：',
    footer: `你收到这封邮件，是因为你在 ${appName} 解锁了一份完整分析。`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `验证你的 ${appName} 电子邮件`,
    preview: `确认电子邮件地址，完成 ${appName} 账号注册。`,
    heading: '验证你的电子邮件',
    greeting: greetingZh(recipientName),
    paragraphs: [`感谢注册 ${appName}。请点选下方按钮确认你的电子邮件地址。`],
    action: { label: '验证电子邮件', url },
    linkHint: '如果按钮无法点选，请将以下链接复制到浏览器中打开：',
    footer: `如果你没有注册 ${appName} 账号，请忽略这封邮件。`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `登录 ${appName}`,
      'email-verification': `验证你的 ${appName} 电子邮件`,
      'forget-password': `重置 ${appName} 密码`,
    }[purpose]
    return {
      subject: `${otp} 是你的 ${appName} 验证码`,
      preview: `使用此验证码${purposeText}。`,
      heading: '你的验证码',
      greeting: greetingZh(recipientName),
      paragraphs: [`请使用以下验证码${purposeText}，验证码 ${expiresInMinutes} 分钟内有效。`],
      code: otp,
      linkHint: '',
      footer: '请勿将验证码告诉任何人。如果这不是你本人的操作，请忽略这封邮件。',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${otp} 是你的 ${appName} 后台操作验证码`,
    preview: '执行敏感后台操作前，请确认是你本人。',
    heading: '确认敏感后台操作',
    greeting: greetingZh(recipientName),
    paragraphs: [
      `有人以你的身份在 ${appName} 后台准备执行敏感操作。请输入以下验证码确认是你本人。验证码 ${expiresInMinutes} 分钟内有效，只能在申请它的浏览器会话中使用。`,
    ],
    code: otp,
    linkHint: '',
    footer:
      '请勿将验证码告诉任何人。如果这不是你本人的操作，你的后台会话可能已被盗用：请退出所有会话并修改密码。',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `登录 ${appName}`,
    preview: `你的 ${appName} 登录链接。`,
    heading: `登录 ${appName}`,
    greeting: greetingZh(recipientName),
    paragraphs: [`点选下方按钮即可登录。链接 ${expiresInMinutes} 分钟内有效，且只能使用一次。`],
    action: { label: '登录', url },
    linkHint: '如果按钮无法点选，请将以下链接复制到浏览器中打开：',
    footer: '如果这不是你本人的操作，请忽略这封邮件。',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `重置你的 ${appName} 密码`,
    preview: `透过此链接为 ${appName} 账号设置新密码。`,
    heading: '重置密码',
    greeting: greetingZh(recipientName),
    paragraphs: [
      `我们收到了重置你 ${appName} 账号密码的请求。请点选下方按钮设置新密码，链接 ${expiresInMinutes} 分钟内有效。`,
    ],
    action: { label: '重置密码', url },
    linkHint: '如果按钮无法点选，请将以下链接复制到浏览器中打开：',
    footer: '如果这不是你本人的操作，请忽略这封邮件，你的密码不会改变。',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName} 邀请你加入 ${appName} 上的 ${workspaceName}`,
    preview: `加入 ${appName} 上的 ${workspaceName} 空间。`,
    heading: `加入 ${workspaceName}`,
    greeting: greetingZh(recipientName),
    paragraphs: [
      `${inviterName} 邀请你以${{ owner: '所有者', admin: '管理员', member: '成员' }[role]}身份加入 ${appName} 上的 ${workspaceName} 空间。`,
      `邀请 ${expiresInDays} 天内有效。`,
    ],
    action: { label: '接受邀请', url },
    linkHint: '如果按钮无法点选，请将以下链接复制到浏览器中打开：',
    footer: '如果你不认识邀请人，请忽略这封邮件。',
  }),
}

const ko: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('ko', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `${appName}에 초대합니다`,
    preview: '가입 초대가 준비되었습니다.',
    heading: '가입 초대',
    greeting: greetingKo(recipientName),
    paragraphs: [
      '가입이 아직 열리지 않았더라도 이 링크로 계정을 만들 수 있습니다. 초대는 7일 동안 유효합니다.',
    ],
    action: { label: '계정 만들기', url },
    linkHint: '버튼이 작동하지 않으면 이 링크를 복사하세요:',
    footer: '대기자 명단에 등록한 적이 없다면 이 메일을 무시하세요.',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `${appName} 뉴스레터 구독을 확인해 주세요`,
    preview: '구독을 확인해야 뉴스레터를 받을 수 있습니다.',
    heading: '구독 확인',
    greeting: greetingKo(recipientName),
    paragraphs: [
      '아래 버튼을 눌러 구독을 확인하세요. 확인한 후에만 뉴스레터가 발송됩니다. 링크는 24시간 동안 유효합니다.',
    ],
    action: { label: '구독 확인', url },
    linkHint: '버튼이 작동하지 않으면 이 링크를 복사하세요:',
    footer: '구독한 적이 없다면 이 메일을 무시하세요.',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingKo(recipientName),
    paragraphs: [body],
    action: { label: '구독 취소', url: unsubscribeUrl },
    linkHint: '이 링크로 구독을 취소할 수 있습니다:',
    footer: '구독을 확인하셨기 때문에 이 메일을 받으셨습니다.',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: `${appName} 환불 요청: ${{ approved: '승인됨', rejected: '거절됨', refunded: '환불 완료' }[status]}`,
    preview: `환불 요청이 ${{ approved: '승인되어 결제 서비스의 확인을 기다리고 있습니다', rejected: '거절되었습니다', refunded: '결제 서비스에서 환불 처리되었습니다' }[status]}.`,
    heading: '환불 요청 진행 상황',
    greeting: greetingKo(recipientName),
    paragraphs: [
      status === 'approved'
        ? '요청이 승인되었습니다. 결제 서비스에서 아직 환불을 확인하지 않았습니다.'
        : status === 'refunded'
          ? '결제 서비스에서 환불을 확인했습니다.'
          : '환불 요청이 거절되었습니다.',
      ...(amount === null ? [] : [`금액: ${amount}.`]),
      ...(note ? [note] : []),
      `도움이 필요하시면 ${supportEmail}(으)로 문의하세요.`,
    ],
    linkHint: '',
    footer: '계정을 삭제하더라도 환불 결과는 요청 시 남긴 연락용 이메일로 발송됩니다.',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `${appName} 상세 풀이가 완성되었습니다`,
    preview: '상세 풀이가 계정에 저장되었습니다.',
    heading: title ?? '상세 풀이 완성',
    greeting: greetingKo(recipientName),
    paragraphs: [
      '상세 풀이가 생성되어 계정에 저장되었습니다. 로그인하면 어느 기기에서든 다시 열어 볼 수 있습니다.',
      '이 풀이는 참고와 자기 성찰을 위한 것이며 의료·법률·투자 조언이 아닙니다.',
    ],
    action: { label: '내 풀이 보기', url },
    linkHint: '버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:',
    footer: `${appName}에서 상세 풀이를 잠금 해제하셨기 때문에 이 메일을 받으셨습니다.`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `${appName} 이메일 주소를 인증해 주세요`,
    preview: `이메일 주소를 확인하고 ${appName} 가입을 완료하세요.`,
    heading: '이메일 인증',
    greeting: greetingKo(recipientName),
    paragraphs: [
      `${appName}에 가입해 주셔서 감사합니다. 아래 버튼을 눌러 이메일 주소를 확인하세요.`,
    ],
    action: { label: '이메일 인증', url },
    linkHint: '버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:',
    footer: `${appName}에 가입한 적이 없다면 이 메일을 무시하세요.`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `${appName}에 로그인하려면`,
      'email-verification': `${appName} 이메일을 인증하려면`,
      'forget-password': `${appName} 비밀번호를 재설정하려면`,
    }[purpose]
    return {
      subject: `${appName} 인증 코드: ${otp}`,
      preview: `${purposeText} 이 코드를 입력하세요.`,
      heading: '인증 코드',
      greeting: greetingKo(recipientName),
      paragraphs: [
        `${purposeText} 아래 코드를 입력하세요. 코드는 ${expiresInMinutes}분 동안 유효합니다.`,
      ],
      code: otp,
      linkHint: '',
      footer:
        '이 코드를 다른 사람에게 알려 주지 마세요. 직접 요청하지 않았다면 이 메일을 무시하세요.',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName} 관리자 작업 인증 코드: ${otp}`,
    preview: '민감한 관리자 작업 전에 본인인지 확인해 주세요.',
    heading: '민감한 관리자 작업 확인',
    greeting: greetingKo(recipientName),
    paragraphs: [
      `${appName} 관리자 콘솔에서 회원님의 계정으로 민감한 작업을 진행하려고 합니다. 본인이 맞다면 아래 코드를 입력하세요. 코드는 ${expiresInMinutes}분 동안 유효하며, 코드를 요청한 브라우저 세션에서만 사용할 수 있습니다.`,
    ],
    code: otp,
    linkHint: '',
    footer:
      '이 코드를 다른 사람에게 알려 주지 마세요. 직접 요청하지 않았다면 관리자 세션이 도용되었을 수 있습니다. 모든 세션에서 로그아웃하고 비밀번호를 변경하세요.',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName} 로그인`,
    preview: `${appName} 로그인 링크입니다.`,
    heading: `${appName} 로그인`,
    greeting: greetingKo(recipientName),
    paragraphs: [
      `아래 버튼을 눌러 로그인하세요. 링크는 ${expiresInMinutes}분 동안 유효하며 한 번만 사용할 수 있습니다.`,
    ],
    action: { label: '로그인', url },
    linkHint: '버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:',
    footer: '직접 요청하지 않았다면 이 메일을 무시하셔도 됩니다.',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName} 비밀번호 재설정`,
    preview: `이 링크로 ${appName} 계정의 새 비밀번호를 설정하세요.`,
    heading: '비밀번호 재설정',
    greeting: greetingKo(recipientName),
    paragraphs: [
      `${appName} 계정의 비밀번호 재설정 요청을 받았습니다. 아래 버튼을 눌러 새 비밀번호를 설정하세요. 링크는 ${expiresInMinutes}분 동안 유효합니다.`,
    ],
    action: { label: '비밀번호 재설정', url },
    linkHint: '버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:',
    footer: '직접 요청하지 않았다면 이 메일을 무시하세요. 비밀번호는 변경되지 않습니다.',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName} 님이 ${appName}의 ${workspaceName}에 초대했습니다`,
    preview: `${appName}의 ${workspaceName} 워크스페이스에 참여하세요.`,
    heading: `${workspaceName} 참여하기`,
    greeting: greetingKo(recipientName),
    paragraphs: [
      `${inviterName} 님이 ${appName}의 ${workspaceName} 워크스페이스에 ${{ owner: '소유자', admin: '관리자', member: '구성원' }[role]}(으)로 초대했습니다.`,
      `초대는 ${expiresInDays}일 동안 유효합니다.`,
    ],
    action: { label: '초대 수락', url },
    linkHint: '버튼이 작동하지 않으면 아래 링크를 복사해 브라우저에 붙여 넣으세요:',
    footer: '초대를 예상하지 못했다면 이 메일을 무시하세요.',
  }),
}

// 西班牙语（中性拉美西语，tú；openspec add-locales-eu-ja 任务 5.7）：按西语习惯写成，不逐句对译英文
const minutesEs = (n: number) => (n === 1 ? '1 minuto' : `${n} minutos`)
const daysEs = (n: number) => (n === 1 ? '1 día' : `${n} días`)

const es: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('es', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `Tu invitación para unirte a ${appName}`,
    preview: 'Ya puedes crear tu cuenta.',
    heading: 'Tienes una invitación',
    greeting: greetingEs(recipientName),
    paragraphs: [
      'Con este enlace puedes crear tu cuenta aunque el registro todavía esté cerrado. La invitación vence en 7 días.',
    ],
    action: { label: 'Crear mi cuenta', url },
    linkHint: 'Si el botón no funciona, copia este enlace:',
    footer: 'Si no te anotaste en la lista de espera, ignora este correo.',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `Confirma tu suscripción a ${appName}`,
    preview: 'Falta un paso para recibir el boletín.',
    heading: 'Confirma tu suscripción',
    greeting: greetingEs(recipientName),
    paragraphs: [
      'Haz clic en el botón para activar la suscripción. Solo te enviaremos el boletín después de que confirmes. El enlace vence en 24 horas.',
    ],
    action: { label: 'Confirmar suscripción', url },
    linkHint: 'Si el botón no funciona, copia este enlace:',
    footer: 'Si no pediste esta suscripción, ignora este correo.',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingEs(recipientName),
    paragraphs: [body],
    action: { label: 'Cancelar suscripción', url: unsubscribeUrl },
    linkHint: 'Puedes darte de baja con este enlace:',
    footer: 'Recibes este correo porque confirmaste tu suscripción.',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: `Solicitud de reembolso en ${appName}: ${{ approved: 'aprobada', rejected: 'rechazada', refunded: 'reembolsada' }[status]}`,
    preview: `Tu solicitud de reembolso fue ${{ approved: 'aprobada', rejected: 'rechazada', refunded: 'procesada por el proveedor de pago' }[status]}.`,
    heading: 'Novedades sobre tu reembolso',
    greeting: greetingEs(recipientName),
    paragraphs: [
      status === 'approved'
        ? 'Aprobamos tu solicitud. El proveedor de pago todavía no confirma el reembolso.'
        : status === 'refunded'
          ? 'El proveedor de pago ya confirmó tu reembolso.'
          : 'Tu solicitud de reembolso fue rechazada.',
      ...(amount === null ? [] : [`Monto: ${amount}.`]),
      ...(note ? [note] : []),
      `Si necesitas ayuda, escríbenos a ${supportEmail}.`,
    ],
    linkHint: '',
    footer: 'Te enviamos esta actualización por correo aunque hayas eliminado tu cuenta.',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `Tu lectura completa de ${appName} está lista`,
    preview: 'Guardamos tu lectura completa en tu cuenta.',
    heading: title ?? 'Tu lectura completa está lista',
    greeting: greetingEs(recipientName),
    paragraphs: [
      'Tu lectura completa ya se generó y quedó guardada en tu cuenta. Puedes volver a abrirla cuando quieras, desde cualquier dispositivo, al iniciar sesión.',
      'La lectura sirve solo como referencia para reflexionar. No es asesoría médica, legal ni de inversión.',
    ],
    action: { label: 'Ver mi lectura', url },
    linkHint: 'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer: `Recibes este correo porque desbloqueaste una lectura en ${appName}.`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `Verifica tu correo en ${appName}`,
    preview: `Confirma tu dirección de correo para terminar de crear tu cuenta en ${appName}.`,
    heading: 'Verifica tu correo',
    greeting: greetingEs(recipientName),
    paragraphs: [
      `Gracias por registrarte en ${appName}. Confirma tu dirección de correo con el botón de abajo.`,
    ],
    action: { label: 'Verificar correo', url },
    linkHint: 'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer: `Si no creaste una cuenta en ${appName}, puedes ignorar este correo.`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `iniciar sesión en ${appName}`,
      'email-verification': `verificar tu correo en ${appName}`,
      'forget-password': `restablecer tu contraseña de ${appName}`,
    }[purpose]
    return {
      subject: `${otp} es tu código de verificación de ${appName}`,
      preview: `Usa este código para ${purposeText}.`,
      heading: 'Tu código de verificación',
      greeting: greetingEs(recipientName),
      paragraphs: [
        `Ingresa el siguiente código para ${purposeText}. Vence en ${minutesEs(expiresInMinutes)}.`,
      ],
      code: otp,
      linkHint: '',
      footer: 'No compartas este código con nadie. Si no lo pediste, ignora este correo.',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${otp} es tu código de verificación de administración de ${appName}`,
    preview: 'Confirma que eres tú antes de una acción de administración sensible.',
    heading: 'Confirma una acción de administración sensible',
    greeting: greetingEs(recipientName),
    paragraphs: [
      `Alguien con tu sesión en el panel de administración de ${appName} va a realizar una acción sensible. Ingresa el siguiente código para confirmar que eres tú. Vence en ${minutesEs(expiresInMinutes)} y solo funciona en la sesión del navegador que lo pidió.`,
    ],
    code: otp,
    linkHint: '',
    footer:
      'No compartas este código. Si no lo pediste, alguien podría estar usando tu sesión de administración: cierra todas las sesiones y cambia tu contraseña.',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `Inicia sesión en ${appName}`,
    preview: `Tu enlace para entrar a ${appName}.`,
    heading: `Inicia sesión en ${appName}`,
    greeting: greetingEs(recipientName),
    paragraphs: [
      `Haz clic en el botón para iniciar sesión. El enlace vence en ${minutesEs(expiresInMinutes)} y solo se puede usar una vez.`,
    ],
    action: { label: 'Iniciar sesión', url },
    linkHint: 'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer: 'Si no pediste este enlace, puedes ignorar este correo.',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `Restablece tu contraseña de ${appName}`,
    preview: `Usa este enlace para elegir una nueva contraseña en ${appName}.`,
    heading: 'Restablece tu contraseña',
    greeting: greetingEs(recipientName),
    paragraphs: [
      `Recibimos una solicitud para restablecer la contraseña de tu cuenta en ${appName}. Elige una nueva con el botón de abajo. El enlace vence en ${minutesEs(expiresInMinutes)}.`,
    ],
    action: { label: 'Restablecer contraseña', url },
    linkHint: 'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer: 'Si no pediste el cambio, ignora este correo: tu contraseña seguirá igual.',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName} te invitó a ${workspaceName} en ${appName}`,
    preview: `Únete al espacio de trabajo ${workspaceName} en ${appName}.`,
    heading: `Únete a ${workspaceName}`,
    greeting: greetingEs(recipientName),
    paragraphs: [
      `${inviterName} te invitó a unirte al espacio de trabajo ${workspaceName} en ${appName} como ${{ owner: 'propietario', admin: 'administrador', member: 'miembro' }[role]}.`,
      `La invitación vence en ${daysEs(expiresInDays)}.`,
    ],
    action: { label: 'Aceptar invitación', url },
    linkHint: 'Si el botón no funciona, copia y pega este enlace en tu navegador:',
    footer: 'Si no esperabas esta invitación, puedes ignorar este correo.',
  }),
}

const ja: CopyBuilders = {
  'reading-summary': (props) => readingSummaryCopy('ja', props),
  'waitlist-invitation': ({ url }, { appName, recipientName }) => ({
    subject: `${appName}へのご招待`,
    preview: 'ご登録の招待をお送りします。',
    heading: 'ご登録のご招待',
    greeting: greetingJa(recipientName),
    paragraphs: [
      '新規登録の受付前でも、このリンクからアカウントを作成できます。招待の有効期限は7日間です。',
    ],
    action: { label: 'アカウントを作成', url },
    linkHint: 'ボタンが使えない場合は、こちらのリンクをコピーしてください：',
    footer: 'ウェイトリストに登録した覚えがない場合は、このメールを破棄してください。',
  }),
  'newsletter-confirmation': ({ url }, { appName, recipientName }) => ({
    subject: `${appName}のメール購読の確認`,
    preview: '確認後にニュースレターをお届けします。',
    heading: '購読の確認',
    greeting: greetingJa(recipientName),
    paragraphs: [
      '下のボタンを押して購読を確認してください。確認が済むまでニュースレターは届きません。リンクの有効期限は24時間です。',
    ],
    action: { label: '購読を確認', url },
    linkHint: 'ボタンが使えない場合は、こちらのリンクをコピーしてください：',
    footer: '購読した覚えがない場合は、このメールを破棄してください。',
  }),
  newsletter: ({ subject, body, unsubscribeUrl }, { recipientName }) => ({
    subject,
    preview: subject,
    heading: subject,
    greeting: greetingJa(recipientName),
    paragraphs: [body],
    action: { label: '配信停止', url: unsubscribeUrl },
    linkHint: 'こちらのリンクから配信を停止できます：',
    footer: '購読を確認いただいたため、このメールをお送りしています。',
  }),

  'refund-update': ({ status, amount, note, supportEmail }, { appName, recipientName }) => ({
    subject: `${appName} 返金リクエスト：${{ approved: '承認', rejected: '却下', refunded: '返金完了' }[status]}`,
    preview: `返金リクエストは${{ approved: '承認され、決済サービスの確認待ちです', rejected: '却下されました', refunded: '決済サービスで返金が確認されました' }[status]}。`,
    heading: '返金リクエストの状況',
    greeting: greetingJa(recipientName),
    paragraphs: [
      status === 'approved'
        ? 'リクエストは承認されました。決済サービスでの返金の確認はまだ完了していません。'
        : status === 'refunded'
          ? '決済サービスで返金が確認されました。'
          : '返金リクエストは却下されました。',
      ...(amount === null ? [] : [`金額：${amount}`]),
      ...(note ? [note] : []),
      `ご不明な点は ${supportEmail} までお問い合わせください。`,
    ],
    linkHint: '',
    footer:
      'アカウントを削除された場合も、返金の結果はリクエスト時の連絡先メールアドレスにお送りします。',
  }),

  'reading-ready': ({ url, title }, { appName, recipientName }) => ({
    subject: title ? `${title} | ${appName}` : `${appName}の詳しい鑑定ができあがりました`,
    preview: '詳しい鑑定をアカウントに保存しました。',
    heading: title ?? '詳しい鑑定ができあがりました',
    greeting: greetingJa(recipientName),
    paragraphs: [
      '詳しい鑑定が完成し、アカウントに保存されました。ログインすれば、どの端末からでもいつでもご覧いただけます。',
      'この鑑定は参考と自己の振り返りのためのものであり、医療・法律・投資に関する助言ではありません。',
    ],
    action: { label: '鑑定を見る', url },
    linkHint: 'ボタンが使えない場合は、次のリンクをコピーしてブラウザに貼り付けてください：',
    footer: `${appName}で詳しい鑑定をご利用いただいたため、このメールをお送りしています。`,
  }),
  'verify-email': ({ url }, { appName, recipientName }) => ({
    subject: `${appName}のメールアドレス確認`,
    preview: `メールアドレスを確認して、${appName}のアカウント登録を完了してください。`,
    heading: 'メールアドレスの確認',
    greeting: greetingJa(recipientName),
    paragraphs: [
      `${appName}にご登録いただき、ありがとうございます。下のボタンを押して、メールアドレスを確認してください。`,
    ],
    action: { label: 'メールアドレスを確認', url },
    linkHint: 'ボタンが使えない場合は、次のリンクをコピーしてブラウザに貼り付けてください：',
    footer: `${appName}のアカウントを作成した覚えがない場合は、このメールを破棄してください。`,
  }),
  otp: ({ otp, purpose, expiresInMinutes }, { appName, recipientName }) => {
    const purposeText = {
      'sign-in': `${appName}へのログイン`,
      'email-verification': `${appName}のメールアドレス確認`,
      'forget-password': `${appName}のパスワード再設定`,
    }[purpose]
    return {
      subject: `${appName}の確認コード：${otp}`,
      preview: `${purposeText}にこのコードをお使いください。`,
      heading: '確認コード',
      greeting: greetingJa(recipientName),
      paragraphs: [
        `${purposeText}に、次のコードをお使いください。コードの有効期限は${expiresInMinutes}分です。`,
      ],
      code: otp,
      linkHint: '',
      footer:
        'このコードは誰にも教えないでください。お心当たりがない場合は、このメールを破棄してください。',
    }
  },
  'admin-step-up-code': ({ otp, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName}の管理操作確認コード：${otp}`,
    preview: '重要な管理操作の前に、ご本人であることを確認してください。',
    heading: '重要な管理操作の確認',
    greeting: greetingJa(recipientName),
    paragraphs: [
      `${appName}の管理画面で、あなたのアカウントから重要な操作が行われようとしています。ご本人の場合は、次のコードを入力してください。コードの有効期限は${expiresInMinutes}分で、コードを要求したブラウザのセッションでのみ使用できます。`,
    ],
    code: otp,
    linkHint: '',
    footer:
      'このコードは誰にも教えないでください。お心当たりがない場合は、管理セッションが不正に使われている可能性があります。すべてのセッションからログアウトし、パスワードを変更してください。',
  }),
  'magic-link': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName}へのログイン`,
    preview: `${appName}のログイン用リンクです。`,
    heading: `${appName}にログイン`,
    greeting: greetingJa(recipientName),
    paragraphs: [
      `下のボタンを押すとログインできます。リンクの有効期限は${expiresInMinutes}分で、一度だけ使用できます。`,
    ],
    action: { label: 'ログイン', url },
    linkHint: 'ボタンが使えない場合は、次のリンクをコピーしてブラウザに貼り付けてください：',
    footer: 'お心当たりがない場合は、このメールを破棄してください。',
  }),
  'reset-password': ({ url, expiresInMinutes }, { appName, recipientName }) => ({
    subject: `${appName}のパスワード再設定`,
    preview: `こちらのリンクから${appName}の新しいパスワードを設定してください。`,
    heading: 'パスワードの再設定',
    greeting: greetingJa(recipientName),
    paragraphs: [
      `${appName}のアカウントのパスワード再設定のリクエストを受け付けました。下のボタンを押して、新しいパスワードを設定してください。リンクの有効期限は${expiresInMinutes}分です。`,
    ],
    action: { label: 'パスワードを再設定', url },
    linkHint: 'ボタンが使えない場合は、次のリンクをコピーしてブラウザに貼り付けてください：',
    footer: 'お心当たりがない場合は、このメールを破棄してください。パスワードは変更されません。',
  }),
  'workspace-invitation': (
    { url, workspaceName, inviterName, role, expiresInDays },
    { appName, recipientName },
  ) => ({
    subject: `${inviterName}さんから${appName}の「${workspaceName}」への招待が届いています`,
    preview: `${appName}のワークスペース「${workspaceName}」に参加しましょう。`,
    heading: `「${workspaceName}」に参加`,
    greeting: greetingJa(recipientName),
    paragraphs: [
      `${inviterName}さんが、${appName}のワークスペース「${workspaceName}」に${{ owner: 'オーナー', admin: '管理者', member: 'メンバー' }[role]}としてあなたを招待しました。`,
      `招待の有効期限は${expiresInDays}日間です。`,
    ],
    action: { label: '招待を承認', url },
    linkHint: 'ボタンが使えない場合は、次のリンクをコピーしてブラウザに貼り付けてください：',
    footer: 'お心当たりのない招待の場合は、このメールを破棄してください。',
  }),
}

function greetingEn(name: string | undefined): string {
  return name ? `Hi ${name},` : 'Hi,'
}

function greetingZh(name: string | undefined): string {
  return name ? `${name}，你好：` : '你好：'
}

function greetingKo(name: string | undefined): string {
  return name ? `${name} 님, 안녕하세요.` : '안녕하세요.'
}

function greetingEs(name: string | undefined): string {
  return name ? `Hola, ${name}:` : 'Hola:'
}

function greetingJa(name: string | undefined): string {
  return name ? `${name} 様` : 'こんにちは。'
}

export const copies: { readonly [L in EmailLocale]: CopyBuilders } = {
  en,
  'zh-Hant': zhHant,
  'zh-Hans': zhHans,
  ko,
  es,
  ja,
}
