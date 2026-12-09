import type { ShareInput } from '../../tools/share.ts'
import { MIN_YEAR } from '../natal-chart/model.ts'
import type { LabeledPlace } from '../natal-chart/place-field.tsx'

/**
 * 年度报告页的表单：出生日期必填，出生时间与出生地可选（两者都有才算行运落宫）。
 * 纯函数，测试与页面共用。
 */

export interface BirthData {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly time: { readonly hour: number; readonly minute: number } | null
  readonly place: LabeledPlace | null
}

export type FormErrors = { readonly date?: 'date' | 'dateRange'; readonly time?: 'time' }

/** `today` 为访客当地日期 `YYYY-MM-DD`；出生日期须在 1900-01-01 与今天之间；时间留空即不知道 */
export function parseForecastForm(
  form: { readonly date: string; readonly time: string; readonly place: LabeledPlace | null },
  today: string,
):
  | { readonly ok: true; readonly birth: BirthData }
  | { readonly ok: false; readonly errors: FormErrors } {
  const errors: { date?: 'date' | 'dateRange'; time?: 'time' } = {}
  const raw = form.date.trim()
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  const year = Number(date?.[1])
  const month = Number(date?.[2])
  const day = Number(date?.[3])
  if (!date) errors.date = 'date'
  else {
    const check = new Date(Date.UTC(2000, month - 1, day))
    check.setUTCFullYear(year)
    if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) errors.date = 'date'
    else if (year < MIN_YEAR || raw > today) errors.date = 'dateRange'
  }
  let time: BirthData['time'] = null
  const clock = form.time.trim()
  if (clock) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(clock)
    const hour = Number(match?.[1])
    const minute = Number(match?.[2])
    if (!match || hour > 23 || minute > 59) errors.time = 'time'
    else time = { hour, minute }
  }
  if (errors.date || errors.time) return { ok: false, errors }
  return { ok: true, birth: { year, month, day, time, place: form.place } }
}

const pad = (value: number) => String(value).padStart(2, '0')

/** `#r=` 分享片段与解锁回跳：日期、可选时间与出生地（坐标、时区与显示名） */
export function shareOfBirth(birth: BirthData): ShareInput {
  return {
    date: `${birth.year}-${pad(birth.month)}-${pad(birth.day)}`,
    time: birth.time ? `${pad(birth.time.hour)}:${pad(birth.time.minute)}` : '',
    ...(birth.place && {
      lat: birth.place.latitude,
      lon: birth.place.longitude,
      tz: birth.place.timeZone,
      place: birth.place.label,
    }),
  }
}

/**
 * annual-west 的请求体：出生日期，出生时间与出生地（坐标与 IANA 时区，同 natal-full 的字段名）要么都带、要么都不带
 * （#410 的复算约定）；只填了其中一项时按只有日期处理。地名不进请求体；行运由服务端复算。
 */
export function unlockInput(birth: BirthData) {
  const { time, place } = birth
  return {
    year: birth.year,
    month: birth.month,
    day: birth.day,
    ...(time &&
      place && {
        hour: time.hour,
        minute: time.minute,
        latitude: place.latitude,
        longitude: place.longitude,
        timeZone: place.timeZone,
      }),
  }
}
