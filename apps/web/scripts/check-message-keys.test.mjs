import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compareWithDebt, missingKeys, readMessages } from './check-message-keys.mjs'

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'msg-keys-'))
  for (const [path, value] of Object.entries(files)) {
    const [locale] = path.split('/')
    mkdirSync(join(dir, locale), { recursive: true })
    writeFileSync(join(dir, path), JSON.stringify(value))
  }
  return dir
}

test('列出各语言相对英文缺的键，整份文件缺失也算', () => {
  const dir = fixture({
    'en/a.json': { $schema: 'x', a_one: 'One', a_two: 'Two' },
    'en/b.json': { b_one: 'B' },
    'ja/a.json': { a_one: '一' },
    'ko/a.json': { a_one: '일', a_two: '이' },
    'ko/b.json': { b_one: '비' },
  })
  assert.deepEqual(missingKeys(readMessages(dir)), {
    ja: { 'a.json': ['a_two'], 'b.json': ['b_one'] },
  })
})

test('新缺的键报错，欠账里已补上的也报错（欠账只许减少）', () => {
  const missing = { ja: { 'a.json': ['a_two', 'a_three'] } }
  const debt = { ja: { 'a.json': ['a_two', 'a_four'] }, es: { 'b.json': ['b_one'] } }
  assert.deepEqual(compareWithDebt(missing, debt), {
    added: [{ locale: 'ja', file: 'a.json', key: 'a_three' }],
    cleared: [
      { locale: 'ja', file: 'a.json', key: 'a_four' },
      { locale: 'es', file: 'b.json', key: 'b_one' },
    ],
  })
})

test('缺口与欠账一致时通过', () => {
  const missing = { ja: { 'a.json': ['a_two'] } }
  assert.deepEqual(compareWithDebt(missing, missing), { added: [], cleared: [] })
})
