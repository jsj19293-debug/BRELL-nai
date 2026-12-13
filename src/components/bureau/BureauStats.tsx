// 알림 모아보기 위 칸: 부서장 메신저가 5분마다 읽어 온 작품별 채팅수(통산·개별)와 우마이·챗플 댓글.
import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, LogIn, RefreshCw, Trash2 } from 'lucide-react'
import { BUREAU_URL } from './BureauPanel'

type Row = { plat: string; id: string; title: string; url: string; approx?: boolean; now: number; today: number | null; yday: number | null; week: number | null; since?: string }
type Cmt = { key: string; plat: string; work: string; author: string; text: string; time: string; url: string; read: boolean }
type State = { rows: Row[]; cmts: Cmt[]; last: Record<string, number>; err: Record<string, string>; running?: boolean; login?: Record<string, boolean> }

const PLAT: Record<string, string> = { eden: '에덴', uumai: '우마이', luna: '루나톡', chatple: '챗플', genit: '젠잇' }
const n = (v: number | null | undefined) => v == null ? '—' : v.toLocaleString('ko-KR')
const d = (v: number | null | undefined) => v == null ? <span className="text-muted-foreground">—</span> : <span className={v > 0 ? 'text-emerald-500' : v < 0 ? 'text-red-500' : 'text-muted-foreground'}>{v > 0 ? '+' : ''}{v.toLocaleString('ko-KR')}</span>
const sum = (rows: Row[], k: 'now' | 'today' | 'yday' | 'week') => rows.some(r => r[k] != null) ? rows.reduce((a, r) => a + (r[k] || 0), 0) : null

export function BureauStats() {
    const [st, setSt] = useState<State | null>(null)
    const [open, setOpen] = useState(() => localStorage.getItem('bureauStats.open') !== '0')
    const [armed, setArmed] = useState(false)
    const load = useCallback(async () => {
        try { const r = await fetch(BUREAU_URL + 'api/mon/state', { cache: 'no-store' }); if (r.ok) setSt(await r.json()) } catch { /* 메신저가 아직 안 켜짐 */ }
    }, [])
    useEffect(() => { void load(); const t = setInterval(load, 60_000); return () => clearInterval(t) }, [load])
    const post = async (path: string) => { try { await fetch(BUREAU_URL + path, { method: 'POST' }) } catch { /* */ } }
    const rows = st?.rows || []
    const extra = (st?.cmts || []).filter(c => (c.plat === 'uumai' || c.plat === 'chatple') && !c.read)
    const byPlat = Object.keys(PLAT).filter(p => rows.some(r => r.plat === p))

    return (
        <div className="rounded-xl border border-border/60 bg-card/40 text-[13px]">
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                <button type="button" className="flex items-center gap-1 font-semibold" onClick={() => setOpen(o => { localStorage.setItem('bureauStats.open', o ? '0' : '1'); return !o })}>
                    {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}채팅수 · 우마이/챗플 댓글
                </button>
                <span className="text-xs text-muted-foreground">통산 <b className="text-foreground">{n(sum(rows, 'now'))}</b> · 오늘 {d(sum(rows, 'today'))} · 어제 {d(sum(rows, 'yday'))} · 7일 {d(sum(rows, 'week'))}{extra.length ? ` · 새 댓글 ${extra.length}` : ''}{st?.running ? ' · 읽는 중…' : ''}</span>
                <div className="ml-auto flex items-center gap-1">
                    <button type="button" className="flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-muted/60" onClick={() => { void post('api/mon/refresh'); setTimeout(load, 30_000); setTimeout(load, 120_000) }}><RefreshCw className="h-3.5 w-3.5" />지금 확인</button>
                    <button type="button" className={"flex items-center gap-1 rounded-md px-2 py-1 text-xs " + (armed ? 'bg-red-500/15 text-red-500' : 'hover:bg-muted/60')} onClick={() => {
                        if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return }
                        setArmed(false); void post('api/mon/reset').then(load)
                    }}><Trash2 className="h-3.5 w-3.5" />{armed ? '정말 리셋? 한 번 더' : '전체 리셋'}</button>
                </div>
            </div>
            {open && (
                <div className="grid gap-3 border-t border-border/40 px-3 py-3">
                    <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span className="text-muted-foreground">로그인(처음 한 번):</span>
                        {Object.entries(PLAT).map(([k, v]) => (
                            <button key={k} type="button" className={"flex items-center gap-1 rounded-md border px-2 py-0.5 " + (st?.login?.[k] ? 'border-red-500/60 text-red-500' : 'border-border/60 hover:bg-muted/60')} onClick={() => { void post('api/mon/login?site=' + k) }}><LogIn className="h-3 w-3" />{v}{st?.login?.[k] ? ' · 필요' : ''}</button>
                        ))}
                    </div>
                    {extra.length > 0 && (
                        <div className="grid gap-1.5">
                            {extra.slice(0, 30).map(c => (
                                <a key={c.key} href={c.url} target="_blank" rel="noreferrer" className="rounded-lg border border-red-500/40 px-2.5 py-1.5 hover:bg-muted/40">
                                    <div className="text-xs text-muted-foreground"><b className="text-foreground">{PLAT[c.plat]}</b> · {c.work} · {c.author} · {c.time}</div>
                                    <div className="whitespace-pre-wrap">{c.text}</div>
                                </a>
                            ))}
                        </div>
                    )}
                    {byPlat.map(p => {
                        const pr = rows.filter(r => r.plat === p)
                        return (
                            <table key={p} className="w-full text-xs">
                                <thead><tr className="text-muted-foreground"><th className="text-left font-semibold text-foreground">{PLAT[p]} · 통산 {n(sum(pr, 'now'))}</th><th className="text-right">지금</th><th className="text-right">오늘</th><th className="text-right">어제</th><th className="text-right">7일</th></tr></thead>
                                <tbody>{pr.map(r => (
                                    <tr key={r.plat + r.id} className="border-t border-border/30"><td className="py-1"><a href={r.url} target="_blank" rel="noreferrer" className="hover:underline">{r.title}</a>{r.approx ? <span className="text-muted-foreground"> (반올림)</span> : null}</td><td className="text-right">{n(r.now)}</td><td className="text-right">{d(r.today)}</td><td className="text-right">{d(r.yday)}</td><td className="text-right">{d(r.week)}</td></tr>
                                ))}</tbody>
                            </table>
                        )
                    })}
                    {!rows.length && <p className="text-xs text-muted-foreground">아직 읽은 값이 없어요. 위 로그인을 한 번 하고 「지금 확인」을 누르거나 5분 기다려 주세요.</p>}
                    {st && Object.entries(st.err || {}).filter(([, v]) => v).map(([k, v]) => <p key={k} className="text-xs text-red-500">{PLAT[k] || k}: {v}</p>)}
                </div>
            )}
        </div>
    )
}
