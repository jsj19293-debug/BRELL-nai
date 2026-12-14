// 우마이 · 챗플: 이 두 곳은 알림 API를 앱이 직접 읽지 못해서, 나이트메어에 같이 들어 있는
// 부서장 메신저(127.0.0.1:47321)가 「플랫폼 연결」과 같은 로그인 프로필로 작품 상세의 댓글을 읽어 둔다.
// 여기서는 그 결과를 알림 모아보기 목록·플랫폼 연결 줄에 다른 플랫폼과 똑같이 끼워 넣는다.
import type { InboxItem, InboxPlatformStatus } from './shared.ts'

const BASE = 'http://127.0.0.1:47321'
export const BUREAU_PLATFORMS = ['uumai', 'chatple'] as const
export type BureauPlatform = (typeof BUREAU_PLATFORMS)[number]
export const isBureauPlatform = (value: unknown): value is BureauPlatform =>
  typeof value === 'string' && (BUREAU_PLATFORMS as readonly string[]).includes(value)

interface BureauComment {
  key: string
  plat: string
  work: string
  workId?: string
  author: string
  text: string
  time: string
  url: string
  seen: number
  read: boolean
}
export interface BureauState {
  cmts?: BureauComment[]
  err?: Record<string, string>
  last?: Record<string, number>
  login?: Record<string, boolean>
  running?: boolean
}

let cache: { at: number; state: BureauState | null } = { at: 0, state: null }
export async function bureauState(force = false): Promise<BureauState | null> {
  if (!force && Date.now() - cache.at < 15_000) return cache.state
  try {
    const response = await fetch(BASE + '/api/mon/state', { cache: 'no-store' })
    cache = { at: Date.now(), state: response.ok ? ((await response.json()) as BureauState) : null }
  } catch {
    cache = { at: Date.now(), state: null }
  }
  return cache.state
}

const SELECT_KEY = 'bureau.inbox.selected.'
export function bureauSelected(platform: BureauPlatform): boolean {
  try {
    return localStorage.getItem(SELECT_KEY + platform) !== '0'
  } catch {
    return true
  }
}
export function setBureauSelected(platform: BureauPlatform, selected: boolean): void {
  try {
    localStorage.setItem(SELECT_KEY + platform, selected ? '1' : '0')
  } catch {
    /* 저장이 안 되면 이번 실행 동안만 */
  }
}

// 사이트마다 시각 표기가 달라서(2026-12-14 09:00 · 26.12.14 09:00 · 3분 전) 한국 시각으로 맞춘다.
function commentAt(time: string, seen: number): string {
  const fallback = new Date((seen || Date.now() / 1000) * 1000).toISOString()
  const value = (time || '').replace(/\s*\(수정됨\)/, '').trim()
  let m = value.match(/^(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?(?:\s+(\d{1,2}):(\d{2}))?/)
  if (!m) {
    const short = value.match(/^(\d{2})\.(\d{2})\.(\d{2})\s+(\d{1,2}):(\d{2})/)
    if (short) m = [short[0], '20' + short[1], short[2], short[3], short[4], short[5]] as RegExpMatchArray
  }
  if (m) {
    const pad = (x: string | undefined, d = '00') => (x ? x.padStart(2, '0') : d)
    const iso = `${m[1]}-${pad(m[2])}-${pad(m[3])}T${pad(m[4])}:${pad(m[5])}:00+09:00`
    return Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : fallback
  }
  const ago = value.match(/^(\d+)\s*(초|분|시간|일|주|개월|달|년)\s*전$/)
  if (ago) {
    const unit: Record<string, number> = { 초: 1, 분: 60, 시간: 3600, 일: 86400, 주: 604800, 개월: 2592000, 달: 2592000, 년: 31536000 }
    return new Date((seen || Date.now() / 1000) * 1000 - Number(ago[1]) * unit[ago[2]] * 1000).toISOString()
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))) return new Date(value).toISOString()
  return fallback
}

export function bureauItems(state: BureauState | null): InboxItem[] {
  return (state?.cmts || [])
    .filter((c) => isBureauPlatform(c.plat))
    .map((c) => ({
      id: 'bureau:' + c.key,
      platform: c.plat as BureauPlatform,
      event: 'comment' as const,
      sourceType: 'comment',
      title: c.work ? `「${c.work}」` : '',
      body: c.text || '',
      actor: { id: null, name: c.author || null },
      work: { id: c.workId || null, title: c.work || null, url: c.url || null },
      at: commentAt(c.time, c.seen),
      unread: !c.read,
      url: c.url || null,
      canReply: false
    }))
}

export function bureauPlatformStatus(state: BureauState | null, platform: BureauPlatform): InboxPlatformStatus & { connected: boolean } {
  if (!state) return { status: 'error', detail: 'BUREAU_OFFLINE', connected: false }
  const err = state.err?.[platform] || ''
  const last = state.last?.[platform]
  const needLogin = !!state.login?.[platform] || err.includes('로그인')
  const at = last ? new Date(last * 1000).toISOString() : null
  return {
    status: needLogin ? 'login' : err ? 'error' : last ? 'ok' : 'pending',
    detail: needLogin ? undefined : err || undefined,
    lastAttempt: at,
    lastSuccess: err ? null : at,
    connected: !!last && !needLogin
  }
}

/** 로그인 창(같은 프로필 크롬)을 연다. 로그인하고 창을 닫으면 다음 차례(5분 안)에 읽는다. */
export async function bureauLogin(platform: BureauPlatform): Promise<string> {
  const response = await fetch(BASE + '/api/mon/login?site=' + platform, { method: 'POST' })
  if (!response.ok) throw new Error((await response.text().catch(() => '')) || 'HTTP_' + response.status)
  return '로그인 창을 열었어요. 로그인한 뒤 그 창을 닫으면 5분 안에 댓글을 모아요.'
}

export async function bureauRefresh(): Promise<void> {
  await fetch(BASE + '/api/mon/refresh', { method: 'POST' }).catch(() => undefined)
  cache.at = 0
}
