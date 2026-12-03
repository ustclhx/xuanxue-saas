import templateConfig from '../../../template.config.ts'

/**
 * 博客的 e2e 测试清单（显式维护，不在测试里另写一套发布判断）。
 * 内容以本地 vite dev 列表页实际显示的为准：dev 保留草稿（content-collections.ts 的 includeDrafts），
 * 只有发布日期已到的文章出现在列表里（features/marketing/content.ts 的 isPublished）。
 * marketing.spec「博客清单与列表页一致」逐语言拿本清单对照列表页，对不上时按报错更新这里。
 */
export interface BlogLocaleFixture {
  /** 列表页显示的全部文章 slug */
  readonly posts: readonly string[]
  /** 列表页显示的全部标签 */
  readonly tags: readonly string[]
  /** 列表、详情与标签页用例使用的样例：sample.tag 必须是 sample.post 的标签 */
  readonly sample: { readonly post: string; readonly tag: string }
}

/** 有已发布文章的语言；不在这里的语言是空列表（空状态、noindex, follow） */
export const BLOG_PUBLISHED: Readonly<Record<string, BlogLocaleFixture>> = {
  en: {
    posts: ['draft-example', 'welcome', 'writing-posts'],
    tags: ['announcement', 'guide'],
    sample: { post: 'welcome', tag: 'guide' },
  },
  'zh-Hant': {
    posts: ['welcome', 'writing-posts'],
    tags: ['announcement', 'guide'],
    sample: { post: 'welcome', tag: 'guide' },
  },
}

/**
 * 空列表语言的 404 样例：在默认语言里真实存在的文章与标签（i18n.untranslated 为 hide，其他语言没有对应版本即 404）。
 * 对照用例确认它们确实出现在默认语言的列表页上，样例不会因清单变化悄悄失效。
 */
export const MISSING_IN_OTHER_LOCALES = { post: 'welcome', tag: 'guide' } as const

/**
 * 定时发布、尚未到期的文章（content/blog/en/scheduled-example.mdx，发布日期 2099-01-01）：
 * 任何语言都不出现在列表里、直接访问 404；对其他语言同时是跨语言缺失的样例。
 */
export const SCHEDULED_POST = 'scheduled-example'

/** 页面 canonical 的规范域名：语言所属站点的第一个 host（en、es 属西方站，其余属东方站） */
export function canonicalOrigin(locale: string): string {
  const { west, east } = templateConfig.sites
  const site = (west.locales as readonly string[]).includes(locale) ? west : east
  return `https://${site.hosts[0]}`
}
