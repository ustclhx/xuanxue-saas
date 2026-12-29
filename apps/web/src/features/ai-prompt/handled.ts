/** 本浏览器关闭或提交过 AI 引荐问询的记录（localStorage，永久；不分工具与语言） */
const HANDLED_KEY = 'ai-prompt-handled:east'

/** 还可以问：没处理过，而且记得住「已处理」（存储不可读写时不问，否则关了还会再出现） */
export function canAskAiPrompt(): boolean {
  try {
    if (window.localStorage.getItem(HANDLED_KEY) !== null) return false
    const probe = `${HANDLED_KEY}:probe`
    window.localStorage.setItem(probe, '1')
    window.localStorage.removeItem(probe)
    return true
  } catch {
    return false
  }
}

export function rememberAiPromptHandled(): void {
  try {
    window.localStorage.setItem(HANDLED_KEY, '1')
  } catch {
    // 存储中途变得不可用：只在本页收起
  }
}
