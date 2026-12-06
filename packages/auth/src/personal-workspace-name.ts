/**
 * 个人空间的默认存储名称（用户可修改）。数据库里保持这个值不变，
 * 页面显示时按语言换成本地化名称（apps/web 的 workspace/display.ts）。
 * 单独成文件、经 `@xuanxue/auth/personal-workspace-name` 导出，供浏览器端判断而不带入服务端代码。
 */
export const PERSONAL_WORKSPACE_NAME = 'Personal'
