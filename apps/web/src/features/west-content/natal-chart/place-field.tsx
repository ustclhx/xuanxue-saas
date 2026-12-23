import {
  createPlaceSearch,
  isValidTimeZone,
  PLACE_ATTRIBUTION,
  PLACE_DATA_VERSION,
  type Place,
  type PlaceSearch,
  type PlaceSlice,
} from '@xuanxue/astro/places'
import { cn } from '@xuanxue/ui'
import type { PlaceOption } from '@xuanxue/ui/project'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { ShareInput } from '../../tools/share.ts'
import { type BirthPlace, formatCoordinates } from './model.ts'

/**
 * 出生地检索（出生星盘与西方站年度报告页共用）：地名按首字母加载 `/geo/places/v<n>/<字母>.json` 静态切片，
 * 不查数据库；国家名按页面语言由 Intl 给出。
 */

let searchInstance: PlaceSearch | null = null
function placeSearch(): PlaceSearch {
  searchInstance ??= createPlaceSearch(async (key) => {
    const url = `/geo/places/v${PLACE_DATA_VERSION}/${key}.json`
    let response = await fetch(url)
    // 2026-12-24 之前的 404 带一年缓存：绕过缓存再取一次，否则这个字母的地名一直搜不到
    if (!response.ok) response = await fetch(url, { cache: 'reload' })
    if (!response.ok) throw new Error(`Place slice ${key}: ${response.status}`)
    return (await response.json()) as PlaceSlice
  })
  return searchInstance
}

const regionNamesByLocale = new Map<string, Intl.DisplayNames | null>()
function countryName(code: string, locale: string): string {
  if (!regionNamesByLocale.has(locale)) {
    try {
      regionNamesByLocale.set(locale, new Intl.DisplayNames([locale], { type: 'region' }))
    } catch {
      regionNamesByLocale.set(locale, null)
    }
  }
  return regionNamesByLocale.get(locale)?.of(code) ?? code
}

function placeLabel(place: Pick<Place, 'name' | 'admin1' | 'country'>, locale: string): string {
  const parts = [place.name]
  if (place.admin1 && place.admin1 !== place.name) parts.push(place.admin1)
  parts.push(countryName(place.country, locale))
  return parts.join(', ')
}

function placeOption(place: Place, index: number, locale: string): PlaceOption {
  return {
    value: `${index}:${place.latitude},${place.longitude}`,
    label: placeLabel(place, locale),
    name: place.alias ? `${place.name} (${place.alias})` : place.name,
    detail: [place.admin1, countryName(place.country, locale)].filter(Boolean).join(', '),
  }
}

export type LabeledPlace = BirthPlace & { readonly label: string }
export type PlaceStatus = 'short' | 'loading' | 'none' | 'failed' | 'ok'

/** 分享片段里的出生地（坐标、时区与显示名）；缺项或越界时为 null */
export function placeFromShare(shared: ShareInput): LabeledPlace | null {
  const { lat, lon, tz, place } = shared
  if (typeof lat !== 'number' || typeof lon !== 'number' || typeof tz !== 'string') return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || !isValidTimeZone(tz)) return null
  const label = typeof place === 'string' ? place.slice(0, 120) : formatCoordinates(lat, lon)
  return {
    name: label,
    admin1: '',
    country: '',
    latitude: lat,
    longitude: lon,
    timeZone: tz,
    label,
  }
}

/** PlaceCombobox 的状态：输入、候选、已选地名与检索状态 */
export function usePlaceField(locale: string) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<{ option: PlaceOption; place: BirthPlace }[]>([])
  const [status, setStatus] = useState<PlaceStatus>('short')
  const [selected, setSelected] = useState<{
    value: string
    place: BirthPlace
    label: string
  } | null>(null)
  const latestQuery = useRef('')

  const onQueryChange = useCallback(
    (text: string) => {
      setQuery(text)
      latestQuery.current = text
      setSelected(null)
      if (text.trim().length < 2) {
        setOptions([])
        setStatus('short')
        return
      }
      setStatus('loading')
      placeSearch()(text, 8).then(
        (places) => {
          if (latestQuery.current !== text) return
          setOptions(
            places.map((place, i) => ({
              option: placeOption(place, i, locale),
              place: {
                name: place.name,
                admin1: place.admin1,
                country: place.country,
                latitude: place.latitude,
                longitude: place.longitude,
                timeZone: place.timeZone,
              },
            })),
          )
          setStatus(places.length > 0 ? 'ok' : 'none')
        },
        () => {
          if (latestQuery.current === text) setStatus('failed')
        },
      )
    },
    [locale],
  )

  const items = useMemo(() => {
    const list = options.map((item) => item.option)
    // 已选地名始终留在列表中，输入框才能显示它的文字
    if (selected && !list.some((item) => item.value === selected.value))
      list.unshift({
        value: selected.value,
        label: selected.label,
        name: selected.label,
        detail: '',
      })
    return list
  }, [options, selected])

  /** 选中候选项；返回是否选中了地名（清空时为 false） */
  const onPick = (value: string): boolean => {
    if (!value) {
      setSelected(null)
      return false
    }
    const hit = options.find((item) => item.option.value === value)
    if (!hit) return false
    setSelected({ value, place: hit.place, label: hit.option.label })
    return true
  }

  /** 从分享片段恢复已选地名 */
  const restore = (place: LabeledPlace | null) => {
    setSelected(place ? { value: 'shared', place, label: place.label } : null)
  }

  const place: LabeledPlace | null = selected ? { ...selected.place, label: selected.label } : null
  return { query, items, status, selected, place, onQueryChange, onPick, restore }
}

/** 地名数据的署名（GeoNames，CC BY 4.0）：页面用到出生地检索时放在页尾 */
export function PlaceAttribution({
  text,
}: {
  text: { readonly before: string; readonly middle: string; readonly after: string }
}) {
  const link = 'text-brand-ink underline underline-offset-4 hover:decoration-2'
  return (
    <p
      className={cn(
        'm-0 text-caption text-ink-subtle',
        'mx-auto w-full max-w-300 px-4 pb-12 sm:px-6',
      )}
    >
      {text.before}
      <a href={PLACE_ATTRIBUTION.url} className={link} rel="noopener">
        {PLACE_ATTRIBUTION.source}
      </a>
      {text.middle}
      <a href={PLACE_ATTRIBUTION.licenseUrl} className={link} rel="noopener license">
        {PLACE_ATTRIBUTION.license}
      </a>
      {text.after}
    </p>
  )
}
