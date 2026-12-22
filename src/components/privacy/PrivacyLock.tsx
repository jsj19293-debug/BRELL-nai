import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Lock, LockOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { usePrivacyStore } from '@/stores/privacy-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useGenerationStore } from '@/stores/generation-store'
import { useSceneStore } from '@/stores/scene-store'
import { useGptImageStore } from '@/stores/gpt-image-store'

const TRACK = 300
const KNOB = 52
const PAD = 4
const MAX = TRACK - KNOB - PAD * 2
const WEEK = ['일', '월', '화', '수', '목', '금', '토']

/**
 * 프라이버시 모드 (Atelier 0.3.0에서 옮김).
 * 설정한 시간 동안 이 창에서 움직임이 없으면 화면을 흐리게 가리고 잠근다. 잠겨 있어도 생성은 계속된다.
 */
export function PrivacyLock() {
    const enabled = useSettingsStore(state => state.privacyEnabled)
    const minutes = useSettingsStore(state => state.privacyMinutes)
    const lockOnHide = useSettingsStore(state => state.privacyLockOnHide)
    const locked = usePrivacyStore(state => state.locked)
    const last = useRef(0)

    useEffect(() => {
        if (!enabled) return
        last.current = Date.now()
        const bump = () => { last.current = Date.now() }
        const events = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const
        for (const event of events) window.addEventListener(event, bump, { passive: true, capture: true })
        const timer = window.setInterval(() => {
            const privacy = usePrivacyStore.getState()
            const limit = useSettingsStore.getState().privacyMinutes * 60_000
            if (!privacy.locked && Date.now() - last.current >= limit) privacy.lock('idle')
        }, 2000)
        return () => {
            for (const event of events) window.removeEventListener(event, bump, { capture: true })
            window.clearInterval(timer)
        }
    }, [enabled, minutes])

    useEffect(() => {
        if (!enabled || !lockOnHide) return
        const onHide = () => {
            if (document.visibilityState === 'hidden') usePrivacyStore.getState().lock('hidden')
        }
        document.addEventListener('visibilitychange', onHide)
        return () => document.removeEventListener('visibilitychange', onHide)
    }, [enabled, lockOnHide])

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const privacy = usePrivacyStore.getState()
            if (privacy.locked) {
                // 잠긴 동안에는 단축키가 뒤 화면에 닿지 않게 막는다.
                event.preventDefault()
                event.stopImmediatePropagation()
                return
            }
            if (useSettingsStore.getState().privacyEnabled
                && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
                && event.key.toLowerCase() === 'l') {
                event.preventDefault()
                event.stopImmediatePropagation()
                privacy.lock('manual')
            }
        }
        window.addEventListener('keydown', onKey, { capture: true })
        return () => window.removeEventListener('keydown', onKey, { capture: true })
    }, [])

    if (!locked) return null
    return <LockScreen onUnlocked={() => { last.current = Date.now() }} />
}

function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
    const { t } = useTranslation()
    const minutes = useSettingsStore(state => state.privacyMinutes)
    const reason = usePrivacyStore(state => state.reason)
    const unlock = usePrivacyStore(state => state.unlock)
    const mainRemaining = useGenerationStore(state => state.isGenerating ? Math.max(1, state.batchCount - state.currentBatch + 1) : 0)
    const sceneRemaining = useSceneStore(state => state.isGenerating ? Math.max(1, state.totalQueuedCount - state.completedCount) : 0)
    const gptRemaining = useGptImageStore(state => state.jobs.filter(job => job.state === 'running' || job.state === 'retrying').length)
    const remaining = mainRemaining + sceneRemaining + gptRemaining
    const [now, setNow] = useState(() => new Date())
    const [x, setX] = useState(0)
    const [dragging, setDragging] = useState(false)
    const [opening, setOpening] = useState(false)
    const [shown, setShown] = useState(false)
    const start = useRef<number | null>(null)

    useEffect(() => {
        const timer = window.setInterval(() => setNow(new Date()), 10_000)
        const frame = requestAnimationFrame(() => setShown(true))
        return () => {
            window.clearInterval(timer)
            cancelAnimationFrame(frame)
        }
    }, [])

    const finish = () => {
        setOpening(true)
        window.setTimeout(() => {
            onUnlocked()
            unlock()
        }, 320)
    }

    const message = reason === 'manual'
        ? t('privacy.lockedManual', '바로 잠그기로 화면을 가렸어요')
        : reason === 'hidden'
            ? t('privacy.lockedHidden', '창을 내려서 화면을 가렸어요')
            : t('privacy.lockedIdle', '{{minutes}}분 동안 움직임이 없어서 화면을 가렸어요', { minutes })
    const hh = String(now.getHours()).padStart(2, '0')
    const mm = String(now.getMinutes()).padStart(2, '0')

    return (
        <div
            data-no-blur
            className={cn(
                // pointer-events-auto: 모달이 떠 있으면 body가 pointer-events:none이라 손잡이가 안 눌린다.
                'pointer-events-auto fixed inset-0 z-[10000] flex select-none flex-col items-center justify-center transition-opacity duration-300',
                shown && !opening ? 'opacity-100' : 'opacity-0',
            )}
            style={{
                backdropFilter: 'blur(56px) saturate(0.5) brightness(0.8)',
                WebkitBackdropFilter: 'blur(56px) saturate(0.5) brightness(0.8)',
                background: 'rgba(20,20,36,0.55)',
            }}
            onContextMenu={event => event.preventDefault()}
        >
            <div className="text-[92px] font-light leading-none tracking-[-0.04em] text-white tabular-nums [text-shadow:0_2px_30px_rgba(0,0,0,0.25)]">
                {hh}:{mm}
            </div>
            <div className="mt-2.5 text-[18px] font-medium text-white/90">
                {now.getMonth() + 1}월 {now.getDate()}일 {WEEK[now.getDay()]}요일
            </div>
            <div className="mt-14 w-[380px] rounded-[28px] bg-[#1c1c24]/85 px-6 pb-5 pt-6 text-center shadow-[0_20px_60px_rgba(20,20,60,0.25)] ring-1 ring-white/10 backdrop-blur-xl">
                <div className="mx-auto grid size-16 place-items-center rounded-[22px] bg-primary/15 text-primary">
                    {opening ? <LockOpen size={30} strokeWidth={2} /> : <Lock size={30} strokeWidth={2} />}
                </div>
                <div className="mt-3.5 text-[19px] font-extrabold tracking-tight text-white">{t('privacy.lockedTitle', '잠겨 있어요')}</div>
                <div className="mt-1.5 text-[13px] text-white/60">{message}</div>
                <div className="relative mx-auto mt-5 h-[60px] overflow-hidden rounded-full bg-white/10" style={{ width: TRACK }}>
                    <div
                        className={cn(
                            'absolute inset-y-0 left-0 rounded-full bg-primary/20',
                            !dragging && 'transition-[width] duration-300 ease-[cubic-bezier(0.22,1.4,0.36,1)]',
                        )}
                        style={{ width: KNOB + PAD * 2 + x }}
                    />
                    <div
                        className="pointer-events-none absolute inset-0 flex items-center justify-center pl-10 text-[14px] font-semibold text-white/50"
                        style={{ opacity: Math.max(0, 1 - (x / MAX) * 1.6) }}
                    >
                        {t('privacy.slide', '밀어서 잠금 해제')}
                    </div>
                    <div
                        role="slider"
                        aria-label={t('privacy.slide', '밀어서 잠금 해제')}
                        aria-valuemin={0}
                        aria-valuemax={MAX}
                        aria-valuenow={Math.round(x)}
                        className={cn(
                            'absolute grid cursor-grab place-items-center rounded-full bg-primary text-primary-foreground shadow-[0_4px_14px_rgba(91,91,214,0.4)] active:cursor-grabbing',
                            !dragging && 'transition-transform duration-300 ease-[cubic-bezier(0.22,1.4,0.36,1)]',
                        )}
                        style={{ left: PAD, top: PAD, width: KNOB, height: KNOB, transform: `translateX(${x}px)` }}
                        onPointerDown={event => {
                            if (opening) return
                            start.current = event.clientX - x
                            setDragging(true)
                            event.currentTarget.setPointerCapture(event.pointerId)
                        }}
                        onPointerMove={event => {
                            if (start.current === null) return
                            setX(Math.max(0, Math.min(MAX, event.clientX - start.current)))
                        }}
                        onPointerUp={() => {
                            if (start.current === null) return
                            start.current = null
                            setDragging(false)
                            if (x > MAX * 0.88) {
                                setX(MAX)
                                finish()
                            } else setX(0)
                        }}
                        onPointerCancel={() => {
                            start.current = null
                            setDragging(false)
                            setX(0)
                        }}
                    >
                        <ChevronRight size={22} strokeWidth={2.2} />
                    </div>
                </div>
                {remaining > 0 && (
                    <div className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-1.5 text-[12px] text-white/60">
                        <i className="size-[7px] animate-pulse rounded-full bg-emerald-500" />
                        {t('privacy.stillGenerating', '생성은 계속 진행 중 · 남은 {{count}}장', { count: remaining })}
                    </div>
                )}
            </div>
        </div>
    )
}
