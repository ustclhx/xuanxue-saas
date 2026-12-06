// 文案键一致检查：apps/web/messages/<语言>/*.json 的键必须和英文（en）一致，缺键时页面会回退成英文。
// 已有的缺口记在 check-message-keys.debt.json（语言 → 文件 → 键），只许减少：
//   - 新缺的键（不在欠账里）→ 失败，报出语言、文件和键名；补上译文，不要加进欠账。
//   - 欠账里的键已经补上或英文已删掉 → 失败，提示从欠账里删掉，保证欠账只减不增。
// 由 `pnpm check` 运行。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from '../../../scripts/lib/is-main.mjs'

const WEB_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const MESSAGES_DIR = join(WEB_ROOT, 'messages')
export const DEBT_FILE = join(WEB_ROOT, 'scripts/check-message-keys.debt.json')
const BASE = 'en'

function keysOf(path) {
  if (!existsSync(path)) return new Set()
  return new Set(Object.keys(JSON.parse(readFileSync(path, 'utf8'))).filter((k) => k !== '$schema'))
}

/** 读取 messages 目录：{ 语言: { 文件: Set<键> } } */
export function readMessages(dir = MESSAGES_DIR) {
  const out = {}
  for (const locale of readdirSync(dir, { withFileTypes: true })) {
    if (!locale.isDirectory()) continue
    out[locale.name] = {}
    for (const file of readdirSync(join(dir, locale.name))) {
      if (file.endsWith('.json')) out[locale.name][file] = keysOf(join(dir, locale.name, file))
    }
  }
  return out
}

/** 各语言相对英文缺的键：{ 语言: { 文件: [键] } }（只列有缺口的） */
export function missingKeys(messages) {
  const base = messages[BASE] ?? {}
  const out = {}
  for (const locale of Object.keys(messages).sort()) {
    if (locale === BASE) continue
    for (const file of Object.keys(base).sort()) {
      const have = messages[locale][file] ?? new Set()
      const missing = [...base[file]].filter((k) => !have.has(k)).sort()
      if (missing.length) {
        out[locale] ??= {}
        out[locale][file] = missing
      }
    }
  }
  return out
}

/** 对照欠账：返回新缺的键与已经还清的欠账 */
export function compareWithDebt(missing, debt) {
  const added = []
  const cleared = []
  for (const [locale, files] of Object.entries(missing))
    for (const [file, keys] of Object.entries(files)) {
      const owed = new Set(debt[locale]?.[file] ?? [])
      for (const key of keys) if (!owed.has(key)) added.push({ locale, file, key })
    }
  for (const [locale, files] of Object.entries(debt))
    for (const [file, keys] of Object.entries(files)) {
      const still = new Set(missing[locale]?.[file] ?? [])
      for (const key of keys) if (!still.has(key)) cleared.push({ locale, file, key })
    }
  return { added, cleared }
}

function main() {
  const missing = missingKeys(readMessages())
  if (process.argv.includes('--print-missing')) {
    // 只在首次建立欠账时使用；之后欠账只许手工删减
    process.stdout.write(`${JSON.stringify(missing, null, 2)}\n`)
    return
  }
  const debt = existsSync(DEBT_FILE) ? JSON.parse(readFileSync(DEBT_FILE, 'utf8')) : {}
  const { added, cleared } = compareWithDebt(missing, debt)
  for (const { locale, file, key } of added)
    console.error(
      `缺文案键：messages/${locale}/${file} 没有 ${key}（英文有）。请在该文件补上这一条的${locale}译文；不要加进欠账。`,
    )
  for (const { locale, file, key } of cleared)
    console.error(
      `欠账已还清：messages/${locale}/${file} 的 ${key} 已补上（或英文已删除），请从 apps/web/scripts/check-message-keys.debt.json 删掉这一条。`,
    )
  if (added.length || cleared.length) process.exit(1)
  const owed = Object.values(debt).reduce(
    (n, files) => n + Object.values(files).reduce((m, keys) => m + keys.length, 0),
    0,
  )
  console.log(`文案键一致检查通过：新缺 0 条，欠账 ${owed} 条（只许减少）`)
}

if (isMain(import.meta.url)) main()
