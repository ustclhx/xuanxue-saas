/**
 * 首屏上可选数据（公告、模拟登录横幅）的读取截止时间：数据库挂起或刚从零唤醒时，
 * 超时即按「没有」降级，整页不陪着等（public-site-availability）。会话鉴权本身不走这里。
 */
export const OPTIONAL_READ_TIMEOUT_MS = 1000

export async function withDeadline<T>(
  run: Promise<T>,
  label: string,
  ms = OPTIONAL_READ_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      run,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
