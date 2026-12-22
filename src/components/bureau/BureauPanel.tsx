// 부서장 메신저 칸: 나이트메어 왼쪽에 펼쳐지는 칸. 같이 켜진 메신저(127.0.0.1:47321)를 그대로 보여 준다.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Bug, ExternalLink, RotateCw, X } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'

export const BUREAU_URL = 'http://127.0.0.1:47321/'
const WIDTH_KEY = 'bureau.panelWidth'

// 왼쪽 풀창 모드가 열려 있는지 (부서장 모드 3개: 팝업 · 프롬프트 칸의 작은 창 · 왼쪽 풀창)
export function useBureauMain(): boolean {
    const [open, setOpen] = useState(() => !!(window as any).__bureauMain)
    useEffect(() => {
        const on = () => setOpen(!!(window as any).__bureauMain)
        window.addEventListener('bureau-main', on)
        on()
        return () => window.removeEventListener('bureau-main', on)
    }, [])
    return open
}

export function BureauPanel({ onClose, embedded, footer }: { onClose?: () => void; embedded?: boolean; footer?: ReactNode }) {
    const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 520)
    const [alive, setAlive] = useState<boolean | null>(null)
    // 메신저 화면은 한 곳에만 띄운다: 왼쪽 「부서장」 칸이 열려 있으면 프롬프트 칸 쪽은 비워 둔다 (렉 줄이기)
    const [mainOpen, setMainOpen] = useState(() => !!(window as any).__bureauMain)
    useEffect(() => {
        if (!embedded) {
            (window as any).__bureauMain = true
            window.dispatchEvent(new Event('bureau-main'))
            return () => { (window as any).__bureauMain = false; window.dispatchEvent(new Event('bureau-main')) }
        }
        const on = () => setMainOpen(!!(window as any).__bureauMain)
        window.addEventListener('bureau-main', on)
        on() // 왼쪽 칸이 먼저 열려 있었으면 바로 반영
        return () => window.removeEventListener('bureau-main', on)
    }, [embedded])
    const [key, setKey] = useState(0)
    const dragging = useRef(false)
    const [debugOn, setDebugOn] = useState(false)
    useEffect(() => { invoke<boolean>('bureau_debug_status').then(setDebugOn).catch(() => {}) }, [])
    const toggleDebug = async () => {
        const next = !debugOn
        await invoke('bureau_set_debug', { on: next })
    }

    // 메신저 서버가 뜰 때까지 기다린다 (나이트메어와 같이 켜지는 데 몇 초 걸린다)
    useEffect(() => {
        let stop = false
        const check = async () => {
            for (let i = 0; i < 40 && !stop; i++) {
                try {
                    await fetch(BUREAU_URL + 'api/ping', { cache: 'no-store', mode: 'no-cors' }) // 나이트메어 화면과 주소가 달라 응답 내용은 못 읽지만, 켜져 있는지는 알 수 있다
                    if (!stop) setAlive(true)
                    return
                } catch {
                    await new Promise(r => setTimeout(r, 750))
                }
            }
            if (!stop) setAlive(false)
        }
        void check()
        return () => { stop = true }
    }, [key])

    const startResize = (e: React.MouseEvent) => {
        e.preventDefault()
        dragging.current = true
        const x0 = e.clientX, w0 = width
        const move = (ev: MouseEvent) => {
            if (!dragging.current) return
            const w = Math.min(Math.max(w0 + ev.clientX - x0, 360), Math.round(window.innerWidth * 0.8))
            setWidth(w)
            localStorage.setItem(WIDTH_KEY, String(w))
        }
        const up = () => { dragging.current = false; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
        window.addEventListener('mousemove', move)
        window.addEventListener('mouseup', up)
    }

    const [popErr, setPopErr] = useState('')
    const popOut = async () => {
        try {
            await invoke('bureau_popout')
            setPopErr('')
            onClose?.()
        } catch (e) {
            setPopErr('따로 창을 못 열었어요: ' + String(e).slice(0, 80))
        }
    }

    // 왼쪽 「부서장」 칸이 열려 있으면 프롬프트 칸 쪽 작은 부서장은 아예 안 띄운다 (겹치지 않게)
    if (embedded && mainOpen) return null
    return (
        <aside className={embedded ? "relative min-w-0 flex-1 flex flex-col rounded-xl border border-border/50 overflow-hidden" : "layout-surface relative min-w-0 flex-shrink-0 flex flex-col bg-card/50 backdrop-blur-sm rounded-2xl border border-border/50 overflow-hidden shadow-lg"} style={embedded ? undefined : { width }}>
            <div className="h-10 flex items-center gap-1 px-3 border-b border-border/50">
                <span className="text-sm font-semibold flex-1">비서실</span>
                <button type="button" className={"flex items-center gap-1 rounded-md px-2 py-1 text-xs " + (debugOn ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "hover:bg-muted/60 text-muted-foreground")} title={debugOn ? '디버깅 포트 켜짐 (9222) — 누르면 끔' : '디버깅 포트 켜기 — 부서장이 나이트메어를 다룰 수 있게'} onClick={() => { void toggleDebug() }}><Bug className="h-3.5 w-3.5" />{debugOn ? '포트 켜짐 9222' : '디버깅 포트'}</button>
                <button type="button" className="p-1.5 rounded-md hover:bg-muted/60" title="다시 불러오기" onClick={() => setKey(k => k + 1)}><RotateCw className="h-4 w-4" /></button>
                <button type="button" className="p-1.5 rounded-md hover:bg-muted/60" title="따로 창으로 열기" onClick={() => { void popOut() }}><ExternalLink className="h-4 w-4" /></button>
                {onClose && <button type="button" className="p-1.5 rounded-md hover:bg-muted/60" title="닫기" onClick={onClose}><X className="h-4 w-4" /></button>}
            </div>
            <div className="flex-1 min-h-0 relative">
                {popErr && <div className="absolute top-0 inset-x-0 z-10 bg-destructive/90 text-destructive-foreground text-xs px-3 py-1">{popErr}</div>}
                {alive ? (
                    <iframe key={key} src={BUREAU_URL} title="비서실 메신저" className="absolute inset-0 h-full w-full border-0 bg-background" allow="clipboard-read; clipboard-write" />
                ) : (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
                        {alive === null ? '비서실 메신저를 켜는 중…' : '비서실 메신저가 아직 안 켜졌어요. 잠시 뒤 ↻ 를 눌러 주세요.'}
                    </div>
                )}
            </div>
            {footer}
            {!embedded && <div className="absolute inset-y-0 right-0 z-30 w-1.5 cursor-col-resize transition-colors hover:bg-primary/30" onMouseDown={startResize} />}
        </aside>
    )
}
