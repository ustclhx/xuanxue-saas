/**
 * AI 引荐问询的文案。不放进 Paraglide：只有少数访客看得到，文案随卡片代码一起按需加载，不进其他页面的字典。
 * 键为东方站已发布语言，漏一种时类型检查报错。
 */
export interface AiPromptCopy {
  /** 问题，同时是文本框的可见标签 */
  readonly question: string
  readonly hint: string
  readonly submit: string
  readonly submitting: string
  readonly close: string
  readonly empty: string
  readonly failed: string
  readonly thanks: string
}

export const AI_PROMPT_COPY = {
  'zh-Hant': {
    question: '你當時問了 AI 什麼，才找到這裡？',
    hint: '選填，最多 500 字。請不要寫姓名、電話等個人資料。',
    submit: '送出',
    submitting: '送出中…',
    close: '關閉',
    empty: '請先填寫你問的內容。',
    failed: '送出失敗，請稍後再試。',
    thanks: '收到了，謝謝你。',
  },
  'zh-Hans': {
    question: '你当时问了 AI 什么，才找到这里？',
    hint: '选填，最多 500 字。请不要写姓名、电话等个人信息。',
    submit: '提交',
    submitting: '提交中…',
    close: '关闭',
    empty: '请先填写你问的内容。',
    failed: '提交失败，请稍后再试。',
    thanks: '收到了，谢谢你。',
  },
  ko: {
    question: 'AI에게 어떤 질문을 하다가 이곳을 알게 되셨나요?',
    hint: '선택 사항이에요(최대 500자). 이름이나 전화번호 같은 개인정보는 적지 말아 주세요.',
    submit: '보내기',
    submitting: '보내는 중…',
    close: '닫기',
    empty: '질문하신 내용을 먼저 적어 주세요.',
    failed: '보내지 못했어요. 잠시 후 다시 시도해 주세요.',
    thanks: '알려 주셔서 감사합니다.',
  },
  ja: {
    question: 'AI にどんな質問をして、このサイトにたどり着きましたか？',
    hint: '回答は任意です（500 文字まで）。お名前や電話番号などの個人情報は書かないでください。',
    submit: '送信',
    submitting: '送信中…',
    close: '閉じる',
    empty: '質問した内容を入力してください。',
    failed: '送信できませんでした。しばらくしてからもう一度お試しください。',
    thanks: '教えていただき、ありがとうございます。',
  },
  en: {
    question: 'What did you ask the AI that led you here?',
    hint: 'Optional, up to 500 characters. Please leave out names, phone numbers, and other personal details.',
    submit: 'Send',
    submitting: 'Sending…',
    close: 'Close',
    empty: 'Please enter what you asked before sending.',
    failed: 'That didn’t go through. Please try again in a moment.',
    thanks: 'Got it, thank you.',
  },
} as const satisfies Record<string, AiPromptCopy>
