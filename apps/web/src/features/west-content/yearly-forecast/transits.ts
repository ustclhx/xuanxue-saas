import { chartHouses } from '@xuanxue/astro/chart'
import { localToUtc } from '@xuanxue/astro/places'
import { type YearTransits, yearTransits } from '@xuanxue/astro/transits'

/**
 * 年度报告页免费区的行运块（annual-report-2027 tasks 7.3）：填了出生时间与地点时，
 * 按出生星盘同一算法算本命宫头（Placidus，高纬度改整宫制），再算报告年的慢行星行运与水逆窗口。
 * 与 annual-west 服务端复算（readings/annual-west.ts 的 natalHouses + yearTransits）同一组函数。
 * 本模块静态引入星历引擎，页面只在需要时动态导入它，首屏脚本不含星历。
 * 报告年由页面传入：本模块不引用页面的其他模块，免得它们被拆成首页也要下载的共享分包。
 */

export interface ForecastSky {
  readonly transits: YearTransits
  /** 出生地纬度超过 66°，Placidus 改用整宫制 */
  readonly highLatitudeFallback: boolean
}

export function forecastSky(
  birth: { readonly year: number; readonly month: number; readonly day: number },
  time: { readonly hour: number; readonly minute: number },
  place: { readonly latitude: number; readonly longitude: number; readonly timeZone: string },
  year: number,
): ForecastSky {
  const { utcMs } = localToUtc({ ...birth, ...time }, place.timeZone)
  const { houses } = chartHouses(utcMs, place.latitude, place.longitude, 'placidus')
  return {
    transits: yearTransits({ houses }, year),
    highLatitudeFallback: houses.highLatitudeFallback,
  }
}
