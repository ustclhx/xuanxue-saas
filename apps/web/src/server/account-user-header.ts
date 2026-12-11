import { ACCOUNT_USER_HEADER, assertAccountUser } from '@xuanxue/auth'

/**
 * HTTP 接口核对页面加载时的用户（@xuanxue/auth/account-user）：
 * 请求头带非空 `x-xuanxue-account-user` 且与当前实时会话用户不一致时抛 409 `ACCOUNT_SWITCHED`；
 * 未带该头时放行，保持向后兼容。
 * 独立于 `@tanstack/react-start/server`，供 HTTP 处理函数与 Node 集成测试直接引入。
 */
export function assertRequestAccountUser(request: Request, sessionUserId: string): void {
  const expected = request.headers.get(ACCOUNT_USER_HEADER)
  if (expected) assertAccountUser(sessionUserId, expected)
}
