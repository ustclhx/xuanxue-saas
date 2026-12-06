import { createFileRoute } from '@tanstack/react-router'
import { listBirthProfiles } from '../../../features/profiles/profiles.functions.ts'
import { ProfilesPage } from '../../../features/profiles/profiles-page.tsx'
import { siteTitle } from '../../../features/seo/site-title.ts'
import { useSiteId } from '../../../features/site/context.tsx'
import { m } from '../../../paraglide/messages.js'
import { getLocale } from '../../../paraglide/runtime.js'

// 出生档案管理（add-birth-profiles-daily-horoscope tasks 5.1）：只在个人空间可用，团队空间按不存在处理
export const Route = createFileRoute('/app/$slug/profiles')({
  // `at`：读取在浏览器发出的时刻，页面据此丢弃早于最近一次写入、晚到的旧列表（profiles-page.tsx）
  loader: async ({ params }) => {
    const at = typeof window === 'undefined' ? -1 : performance.now()
    return { profiles: await listBirthProfiles({ data: { slug: params.slug } }), at }
  },
  staleTime: 0,
  head: ({ matches }) => ({
    meta: [
      { title: siteTitle(m.profiles_title(), matches) },
      { name: 'robots', content: 'noindex, nofollow' },
    ],
  }),
  component: ProfilesRoute,
})

function ProfilesRoute() {
  const snapshot = Route.useLoaderData()
  const { slug } = Route.useParams()
  const site = useSiteId()
  return <ProfilesPage key={slug} slug={slug} site={site} locale={getLocale()} initial={snapshot} />
}
