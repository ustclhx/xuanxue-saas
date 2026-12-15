import type { SiteId } from '@xuanxue/config'
import templateConfig from '../../../template.config.ts'

export const siteOrigins: Record<SiteId, string> = {
  east: new URL(process.env.EAST_URL ?? `https://${templateConfig.sites.east.hosts[0]}`).origin,
  west: new URL(
    process.env.WEST_URL ?? process.env.APP_URL ?? `https://${templateConfig.sites.west.hosts[0]}`,
  ).origin,
}
