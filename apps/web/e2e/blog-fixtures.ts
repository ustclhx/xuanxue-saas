import { readdirSync, readFileSync } from 'node:fs'
import {
  isPublished,
  type PostLike,
  publishedPostLocales,
} from '../src/features/marketing/content.ts'

/**
 * 本地 dev 服务器上的博客发布状态（e2e 用）：读 content/blog/<语言>/<slug>.mdx 的 frontmatter，
 * 按产品同一规则（features/marketing/content.ts 的 isPublished / publishedPostLocales）判断。
 * vite dev 保留草稿（content-collections.ts 的 includeDrafts），所以这里不按 draft 过滤，只按发布日期。
 * 某语言发布第一篇文章后，用例自动从「空列表」分支切到「有文章」分支。
 */
const BLOG_DIR = new URL('../content/blog/', import.meta.url)

function frontmatter(source: string, key: string): string | undefined {
  const head = /^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? ''
  return new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(head)?.[1]?.trim()
}

function readPosts(): PostLike[] {
  return readdirSync(BLOG_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((dir) =>
      readdirSync(new URL(`${dir.name}/`, BLOG_DIR))
        .filter((file) => file.endsWith('.mdx'))
        .map((file) => {
          const source = readFileSync(new URL(`${dir.name}/${file}`, BLOG_DIR), 'utf8')
          const date = frontmatter(source, 'date')
          if (!date) throw new Error(`Blog post without date: ${dir.name}/${file}`)
          const tags = (frontmatter(source, 'tags') ?? '')
            .replace(/^\[|\]$/g, '')
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean)
          return { locale: dir.name, slug: file.replace(/\.mdx$/, ''), date, tags }
        }),
    )
}

const posts = readPosts()
const now = new Date()

/** 有已发布文章的语言 */
export const blogLocales: readonly string[] = publishedPostLocales(posts, now)

/** 该语言已发布的文章（新的在前），以及未到发布日期的文章 */
export function blogPosts(locale: string) {
  const own = posts
    .filter((post) => post.locale === locale)
    .sort((a, b) => b.date.localeCompare(a.date))
  return {
    published: own.filter((post) => isPublished(post, now)),
    scheduled: own.filter((post) => !isPublished(post, now)),
  }
}
