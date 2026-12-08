import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hubTitleIssues, LOCALES } from './check-content-zodiac-pair.mjs'

test('英语生肖配对总表 Title 须以 Free Chinese Zodiac Compatibility 开头且含 Checker，改成 Chart 报错并写明怎么改', () => {
  const spec = LOCALES.en
  assert.deepEqual(hubTitleIssues(spec, 'Free Chinese Zodiac Compatibility Checker'), [])
  const chart = hubTitleIssues(spec, 'Free Chinese Zodiac Compatibility Chart')
  assert.equal(chart.length, 1)
  assert.match(chart[0], /须含「Checker」.*写成「Free Chinese Zodiac Compatibility Checker」/)
  assert.match(
    hubTitleIssues(spec, 'Chinese Zodiac Compatibility Checker')[0],
    /应以「Free Chinese Zodiac Compatibility」开头/,
  )
})

test('其他语言总表只查开头，不要求 Checker', () => {
  assert.deepEqual(hubTitleIssues(LOCALES.ko, '띠궁합 표: 열두 띠 78가지 조합 한눈에 보기'), [])
})
