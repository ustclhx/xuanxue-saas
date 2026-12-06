import { describe, expect, it } from 'vitest'
import { applyDefault, applyDeleted, applySaved } from './list-state.ts'
import type { BirthProfile } from './schema.ts'

// 写入成功后在页面列表上应用结果，规则须与 service.ts 一致（更新时间倒序、唯一默认、删除默认后顺延）
const row = (id: string, isDefault = false) => ({ id, isDefault }) as BirthProfile
const ids = (list: BirthProfile[]) => list.map((item) => `${item.id}${item.isDefault ? '*' : ''}`)

describe('档案列表的本地更新', () => {
  it('新建与修改的档案排到最前；新默认取代旧默认', () => {
    expect(ids(applySaved([], row('a', true)))).toEqual(['a*'])
    expect(ids(applySaved([row('a', true), row('b')], row('c')))).toEqual(['c', 'a*', 'b'])
    expect(ids(applySaved([row('a', true), row('b')], row('c', true)))).toEqual(['c*', 'a', 'b'])
    expect(ids(applySaved([row('a', true), row('b')], row('b')))).toEqual(['b', 'a*'])
  })

  it('设为默认只移动默认标记，不改顺序', () => {
    expect(ids(applyDefault([row('a', true), row('b')], 'b'))).toEqual(['a', 'b*'])
  })

  it('删除默认档案后最近更新的一份成为默认；删除非默认不影响默认', () => {
    expect(ids(applyDeleted([row('a', true), row('b'), row('c')], 'a'))).toEqual(['b*', 'c'])
    expect(ids(applyDeleted([row('a'), row('b', true), row('c')], 'b'))).toEqual(['a*', 'c'])
    expect(ids(applyDeleted([row('a', true), row('b')], 'b'))).toEqual(['a*'])
    expect(applyDeleted([row('a', true)], 'a')).toEqual([])
  })
})
