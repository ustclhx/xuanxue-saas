import type { BirthProfile } from './schema.ts'

/**
 * 档案写入成功后直接在页面列表上应用结果，不再等一次重新读取：生产环境每次服务端调用要 1～3 秒，
 * 抽屉关上后列表仍停在旧状态（空态），用户会以为没保存。
 * 规则与 service.ts 一致：列表按更新时间倒序，新建与修改的档案排到最前；默认档案只有一份；
 * 设为默认不改更新时间；删除默认档案后，剩下的最近更新的一份成为默认。
 */
export function applySaved(list: readonly BirthProfile[], saved: BirthProfile): BirthProfile[] {
  const rest = list
    .filter((profile) => profile.id !== saved.id)
    .map((profile) =>
      saved.isDefault && profile.isDefault ? { ...profile, isDefault: false } : profile,
    )
  return [saved, ...rest]
}

export function applyDefault(list: readonly BirthProfile[], id: string): BirthProfile[] {
  return list.map((profile) =>
    profile.isDefault === (profile.id === id)
      ? profile
      : { ...profile, isDefault: profile.id === id },
  )
}

export function applyDeleted(list: readonly BirthProfile[], id: string): BirthProfile[] {
  const removed = list.find((profile) => profile.id === id)
  const rest = list.filter((profile) => profile.id !== id)
  const [next] = rest
  return removed?.isDefault && next && !rest.some((profile) => profile.isDefault)
    ? applyDefault(rest, next.id)
    : rest
}
