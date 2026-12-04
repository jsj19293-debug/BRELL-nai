import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { convertFileSrc } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { open as openDialog, save } from '@tauri-apps/plugin-dialog'
import { readFile, writeFile } from '@tauri-apps/plugin-fs'
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, RefreshCw, Save, Sparkles, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import type { SceneCard } from '@/stores/scene-store'
import { useFolderStore } from '@/stores/folder-store'
import { resolveWorkRoot } from '@/lib/rell-folders'
import { sanitizeSceneFolderName } from '@/lib/scene-path'
import { formatBytes } from '@/lib/scene-webp-export'
import { buildAnimatedWebp } from '@/lib/webp-anim'
import {
    COVER_SIZE_PRESETS, COVER_TARGET_MB, COVER_TRANSITIONS, LIVE_DEFAULT_STRENGTH, COVER_TRANSITION_GROUPS, coverCandidates, nextCompressStep,
    planCoverTimeline, scaledSize,
    type CompressStep, type CoverFit, type CoverMotion, type CoverTransition,
} from '@/lib/webp-cover'
import { drawCoverFrame, makeCoverCanvas, makeCoverKit, releaseCoverKit } from '@/lib/webp-cover-draw'

export interface CoverMakerProps {
    /** 작품(씬 프리셋). 없으면 파일에서 고른 이미지로만 만든다 */
    presetId: string | null
    presetName: string
    /** 씬 모드에 보이는 순서 그대로 */
    scenes: SceneCard[]
    /** 처음부터 담아 둘 씬 (씬 모드 선택 모드에서 열 때) */
    initialSceneIds?: string[]
    /** 값이 바뀌면 고른 것 · 결과를 처음 상태로 되돌린다 */
    resetKey?: unknown
    /** 파일에서 이미지 추가 버튼 */
    allowFiles?: boolean
    /** 만드는 중인지 알려 준다 (창을 못 닫게 하는 데 쓴다) */
    onBusyChange?: (busy: boolean) => void
}

/** 표지에 들어갈 한 장: 씬의 이미지 또는 파일 */
interface Pick {
    key: string
    sceneId?: string
    imageId?: string
    path?: string
    /** 비우면 기본 시간 */
    seconds: string
}

const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path
const scenePick = (scene: SceneCard): Pick => ({ key: `s:${scene.id}`, sceneId: scene.id, imageId: coverCandidates(scene.images)[0].id, seconds: '' })

interface CoverSettings {
    presetId: string
    fit: CoverFit
    holdSeconds: number
    transition: CoverTransition
    transitionSeconds: number
    motion: CoverMotion
    /** 라이브 흔들림: 그림 전체만 아주 살짝 흔든다 */
    live: boolean
    /** 흔들림 세기 0.1~1 */
    liveStrength: number
    vignette: boolean
    glow: boolean
    shine: boolean
    loop: boolean
    fps: number
    quality: number
    targetMb: number
}

const DEFAULT_SETTINGS: CoverSettings = {
    presetId: 'babe',
    fit: 'cover',
    holdSeconds: 2,
    transition: 'dissolve',
    transitionSeconds: 0.8,
    motion: 'zoomIn',
    live: false,
    liveStrength: LIVE_DEFAULT_STRENGTH,
    vignette: false,
    glow: false,
    shine: false,
    loop: true,
    fps: 15,
    quality: 90,
    targetMb: 10,
}

const STORAGE_KEY = 'nais2-scene-cover'

function loadSettings(): CoverSettings {
    try {
        const raw = localStorage.getItem(STORAGE_KEY)
        const settings: CoverSettings = raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : DEFAULT_SETTINGS
        // 없어진 전환 id 가 저장돼 있으면 디졸브로
        if (!COVER_TRANSITIONS.some(item => item.id === settings.transition)) settings.transition = 'dissolve'
        return settings
    } catch {
        return DEFAULT_SETTINGS
    }
}

function storeSettings(settings: CoverSettings) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)) } catch { /* 저장 못 해도 이번 창에서는 쓴다 */ }
}

const MOTIONS: Array<{ id: CoverMotion; label: string }> = [
    { id: 'zoomIn', label: '켄번스 줌인' },
    { id: 'zoomOut', label: '켄번스 줌아웃' },
    { id: 'panLeft', label: '왼쪽 팬' },
    { id: 'panRight', label: '오른쪽 팬' },
    { id: 'breathe', label: '숨쉬기' },
    { id: 'none', label: '없음' },
]

const FPS_CHOICES: Array<{ fps: number; label: string }> = [
    { fps: 10, label: '가볍게 10' },
    { fps: 15, label: '보통 15' },
    { fps: 24, label: '부드럽게 24' },
]

const chipClass = (active: boolean) => cn(
    'rounded-md border px-2.5 py-1.5 text-xs transition-colors',
    active ? 'border-primary bg-primary/10 text-foreground' : 'border-border/60 text-muted-foreground hover:bg-muted/50',
)

const imageSrc = (url: string) => (url.startsWith('data:') ? url : convertFileSrc(url))

async function loadImage(url: string): Promise<ImageBitmap> {
    const blob = url.startsWith('data:')
        ? await (await fetch(url)).blob()
        : new Blob([(await readFile(url)) as unknown as BlobPart])
    return createImageBitmap(blob)
}

function encodeWebp(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
    return new Promise((resolve, reject) => canvas.toBlob(
        blob => {
            if (!blob || blob.type !== 'image/webp') return reject(new Error('WebP 인코딩을 지원하지 않습니다'))
            void blob.arrayBuffer().then(buffer => resolve(new Uint8Array(buffer)), reject)
        },
        'image/webp',
        quality / 100,
    ))
}

interface BuildResult {
    url: string
    bytes: Uint8Array
    width: number
    height: number
    step: CompressStep
    frames: number
    overTarget: boolean
}

/**
 * 움직이는 WebP 표지 만들기 본체 (씬 모드 창 · 표지 탭이 같이 쓴다):
 * 장면 고르기 → 순서 · 컷 정하기 → 전환 · 효과 → 목표 용량에 맞춰 압축.
 */
export function CoverMaker({ presetId, presetName, scenes, initialSceneIds, resetKey, allowFiles = false, onBusyChange }: CoverMakerProps) {
    const { t } = useTranslation()
    const linkedFolder = useFolderStore(state => (presetId ? state.links[presetId] : undefined))
    const [settings, setSettingsState] = useState<CoverSettings>(loadSettings)
    const [picks, setPicks] = useState<Pick[]>([])
    const [building, setBuilding] = useState(false)
    const [status, setStatus] = useState('')
    const [result, setResult] = useState<BuildResult | null>(null)
    const cancelRef = useRef(false)

    const sceneById = useMemo(() => new Map(scenes.map(scene => [scene.id, scene])), [scenes])
    const scenesWithImages = useMemo(() => scenes.filter(scene => scene.images.length > 0), [scenes])

    const clearResult = () => setResult(null)

    const setSettings = (patch: Partial<CoverSettings>) => {
        setSettingsState(current => {
            const next = { ...current, ...patch }
            storeSettings(next)
            return next
        })
        clearResult()
    }

    // 처음 · 다시 열 때: 선택 모드에서 왔으면 고른 씬을 씬 순서대로 담는다
    useEffect(() => {
        clearResult()
        setStatus('')
        const wanted = new Set(initialSceneIds || [])
        setPicks(wanted.size === 0 ? [] : scenesWithImages.filter(scene => wanted.has(scene.id)).map(scenePick))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [resetKey])

    useEffect(() => () => { if (result) URL.revokeObjectURL(result.url) }, [result])
    useEffect(() => { onBusyChange?.(building) }, [building, onBusyChange])

    /** 표지에 들어갈 이미지 주소. 씬이 지워졌거나 다른 작품으로 바꿨으면 undefined */
    const urlOf = (pick: Pick): string | undefined => {
        if (pick.path) return pick.path
        const scene = pick.sceneId ? sceneById.get(pick.sceneId) : undefined
        if (!scene || scene.images.length === 0) return undefined
        return (scene.images.find(image => image.id === pick.imageId) || coverCandidates(scene.images)[0]).url
    }
    const validPicks = picks.filter(pick => urlOf(pick))

    const togglePick = (scene: SceneCard) => {
        setPicks(current => current.some(pick => pick.sceneId === scene.id)
            ? current.filter(pick => pick.sceneId !== scene.id)
            : [...current, scenePick(scene)])
        clearResult()
    }
    const removePick = (key: string) => {
        setPicks(current => current.filter(pick => pick.key !== key))
        clearResult()
    }
    const handleAddFiles = async () => {
        try {
            const selected = await openDialog({
                multiple: true,
                filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] }],
            })
            const paths = (Array.isArray(selected) ? selected : selected ? [selected] : []).filter((path): path is string => typeof path === 'string')
            if (paths.length === 0) return
            const sorted = [...paths].sort((a, b) => fileNameOf(a).localeCompare(fileNameOf(b), undefined, { numeric: true }))
            setPicks(current => [...current, ...sorted.map((path, index) => ({ key: `f:${Date.now()}:${index}:${path}`, path, seconds: '' }))])
            clearResult()
        } catch (error) {
            toast({ title: t('scene.cover.pickFailed', '파일을 고르지 못했어요'), description: String(error), variant: 'destructive' })
        }
    }
    const movePick = (index: number, delta: number) => {
        setPicks(current => {
            const target = index + delta
            if (target < 0 || target >= current.length) return current
            const next = [...current]
            ;[next[index], next[target]] = [next[target], next[index]]
            return next
        })
        clearResult()
    }
    const cycleImage = (index: number) => {
        setPicks(current => current.map((pick, i) => {
            if (i !== index) return pick
            const scene = pick.sceneId ? sceneById.get(pick.sceneId) : undefined
            if (!scene || scene.images.length < 2) return pick
            const list = coverCandidates(scene.images)
            const at = list.findIndex(image => image.id === pick.imageId)
            return { ...pick, imageId: list[(at + 1) % list.length].id }
        }))
        clearResult()
    }
    const setPickSeconds = (index: number, seconds: string) => {
        setPicks(current => current.map((pick, i) => (i === index ? { ...pick, seconds } : pick)))
        clearResult()
    }

    const holdMsOf = (pick: Pick) => {
        const own = Number(pick.seconds)
        const seconds = pick.seconds.trim() !== '' && Number.isFinite(own) && own > 0 ? own : settings.holdSeconds
        return Math.round(Math.min(30, Math.max(0.2, seconds)) * 1000)
    }
    const totalSeconds = (validPicks.reduce((sum, pick) => sum + holdMsOf(pick), 0)
        + (settings.transition === 'cut' || validPicks.length < 2
            ? 0
            : (settings.loop ? validPicks.length : validPicks.length - 1) * settings.transitionSeconds * 1000)) / 1000

    const sizePreset = COVER_SIZE_PRESETS.find(preset => preset.id === settings.presetId) || COVER_SIZE_PRESETS[0]
    const animatedHold = settings.motion !== 'none' || settings.live || settings.shine

    const handleBuild = async () => {
        if (validPicks.length === 0 || building) return
        setBuilding(true)
        cancelRef.current = false
        clearResult()
        const bitmaps: ImageBitmap[] = []
        const canvas = makeCoverCanvas(2, 2)
        const kit = makeCoverKit()
        try {
            setStatus(t('scene.cover.loading', '이미지 읽는 중…'))
            for (const pick of validPicks) bitmaps.push(await loadImage(urlOf(pick)!))
            const holdMs = validPicks.map(holdMsOf)
            const targetBytes = settings.targetMb > 0 ? settings.targetMb * 1024 * 1024 : Infinity

            let step: CompressStep | null = { quality: settings.quality, fps: settings.fps, scale: 1 }
            let best: { bytes: Uint8Array; width: number; height: number; step: CompressStep; frames: number } | null = null
            let attempt = 0
            while (step) {
                attempt++
                const size = scaledSize(sizePreset.width, sizePreset.height, step.scale)
                canvas.width = size.width
                canvas.height = size.height
                const ctx = canvas.getContext('2d')
                if (!ctx) throw new Error('Canvas is not available')
                ctx.imageSmoothingQuality = 'high'
                const frames = planCoverTimeline({
                    holdMs,
                    transition: settings.transition,
                    transitionMs: settings.transitionSeconds * 1000,
                    fps: step.fps,
                    loop: settings.loop,
                    animatedHold,
                })
                const encoded: Array<{ bytes: Uint8Array; durationMs: number }> = []
                for (let index = 0; index < frames.length; index++) {
                    if (cancelRef.current) throw new Error('cancelled')
                    drawCoverFrame(ctx, kit, bitmaps, frames[index], {
                        width: size.width,
                        height: size.height,
                        fit: settings.fit,
                        transition: settings.transition,
                        motion: settings.motion,
                        live: settings.live,
                        liveStrength: settings.liveStrength,
                        vignette: settings.vignette,
                        glow: settings.glow,
                        shine: settings.shine,
                    })
                    encoded.push({ bytes: await encodeWebp(canvas, step.quality), durationMs: frames[index].durationMs })
                    if (index % 4 === 0 || index === frames.length - 1) {
                        setStatus(t('scene.cover.encoding', '{{attempt}}차 · 화질 {{q}} · {{done}}/{{total}} 프레임', {
                            attempt, q: step.quality, done: index + 1, total: frames.length,
                        }))
                    }
                }
                const bytes = buildAnimatedWebp(encoded, size.width, size.height)
                best = { bytes, width: size.width, height: size.height, step, frames: frames.length }
                if (bytes.length <= targetBytes) break
                step = nextCompressStep(step, animatedHold || settings.transition !== 'cut')
            }
            if (!best) return
            setResult({
                url: URL.createObjectURL(new Blob([best.bytes as unknown as BlobPart], { type: 'image/webp' })),
                bytes: best.bytes,
                width: best.width,
                height: best.height,
                step: best.step,
                frames: best.frames,
                overTarget: best.bytes.length > targetBytes,
            })
            setStatus('')
        } catch (error) {
            if (String(error).includes('cancelled')) {
                setStatus(t('scene.cover.cancelled', '멈췄어요'))
            } else {
                console.error('Scene cover build failed:', error)
                setStatus('')
                toast({ title: t('scene.cover.failed', '표지를 만들지 못했어요'), description: String(error), variant: 'destructive' })
            }
        } finally {
            bitmaps.forEach(bitmap => bitmap.close())
            canvas.width = canvas.height = 0
            releaseCoverKit(kit)
            setBuilding(false)
        }
    }

    const handleSave = async () => {
        if (!result) return
        try {
            const folder = linkedFolder || (presetId
                ? await join(await resolveWorkRoot(), sanitizeSceneFolderName(presetName, 'Default'))
                : await resolveWorkRoot())
            const name = `${sanitizeSceneFolderName(presetName || '표지', 'cover')}_표지_${sizePreset.label.split(' ')[0]}.webp`
            const path = await save({ defaultPath: await join(folder, name), filters: [{ name: 'WebP', extensions: ['webp'] }] })
            if (!path) return
            await writeFile(path, result.bytes)
            toast({ title: t('scene.cover.saved', '표지를 저장했어요'), description: path, variant: 'success' })
        } catch (error) {
            toast({ title: t('scene.cover.saveFailed', '저장하지 못했어요'), description: String(error), variant: 'destructive' })
        }
    }

    const pickIndexOf = (sceneId: string) => validPicks.findIndex(pick => pick.sceneId === sceneId)

    return (
                <div className="grid gap-5 md:grid-cols-[1fr_340px]">
                    {/* 왼쪽: 씬 고르기 · 순서 */}
                    <div className="grid min-w-0 content-start gap-3">
                        <div className="flex items-center justify-between">
                            <Label>{t('scene.cover.pickScenes', '씬 고르기')}</Label>
                            <div className="flex gap-1">
                                <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" disabled={building}
                                    onClick={() => { setPicks(current => [...current.filter(pick => pick.path), ...scenesWithImages.map(scenePick)]); clearResult() }}>
                                    {t('scene.cover.pickAll', '전부')}
                                </Button>
                                <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" disabled={building || picks.length === 0}
                                    onClick={() => { setPicks([]); clearResult() }}>
                                    {t('scene.cover.pickNone', '비우기')}
                                </Button>
                                {allowFiles && (
                                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={building} onClick={() => void handleAddFiles()}>
                                        <ImagePlus className="mr-1 h-3.5 w-3.5" />
                                        {t('scene.cover.addFiles', '파일에서 추가')}
                                    </Button>
                                )}
                            </div>
                        </div>
                        <div className="grid max-h-[260px] grid-cols-4 gap-2 overflow-y-auto rounded-lg border border-border/60 p-2 sm:grid-cols-6">
                            {scenesWithImages.length === 0 && (
                                <p className="col-span-full py-6 text-center text-xs text-muted-foreground">
                                    {allowFiles
                                        ? t('scene.cover.noImagesFiles', '이미지가 있는 씬이 없습니다 · 파일에서 추가할 수 있어요')
                                        : t('scene.cover.noImages', '이미지가 있는 씬이 없습니다')}
                                </p>
                            )}
                            {scenesWithImages.map(scene => {
                                const order = pickIndexOf(scene.id)
                                const pick = order >= 0 ? validPicks[order] : null
                                const url = pick ? urlOf(pick) : coverCandidates(scene.images)[0].url
                                return (
                                    <button
                                        key={scene.id}
                                        type="button"
                                        disabled={building}
                                        onClick={() => togglePick(scene)}
                                        className={cn(
                                            'relative overflow-hidden rounded-md border-2 text-left transition-all',
                                            order >= 0 ? 'border-primary' : 'border-transparent opacity-70 hover:opacity-100',
                                        )}
                                        title={scene.name}
                                    >
                                        {url && <img src={imageSrc(url)} alt="" loading="lazy" decoding="async" className="aspect-[2/3] w-full object-cover" />}
                                        {order >= 0 && (
                                            <span className="absolute left-1 top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                                                {order + 1}
                                            </span>
                                        )}
                                        <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-0.5 text-[10px] text-white">{scene.name}</span>
                                    </button>
                                )
                            })}
                        </div>

                        <div className="grid gap-2">
                            <Label>
                                {t('scene.cover.order', '표지 순서')}
                                <span className="ml-2 text-xs font-normal text-muted-foreground">
                                    {t('scene.cover.orderSummary', '{{n}}장 · 한 바퀴 {{s}}초', { n: validPicks.length, s: totalSeconds.toFixed(1) })}
                                </span>
                            </Label>
                            {validPicks.length === 0 ? (
                                <p className="rounded-md bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                                    {t('scene.cover.orderEmpty', '위에서 씬을 누르면 여기에 순서대로 담겨요')}
                                </p>
                            ) : (
                                <div className="flex gap-2 overflow-x-auto pb-1">
                                    {picks.map((pick, index) => {
                                        const url = urlOf(pick)
                                        const scene = pick.sceneId ? sceneById.get(pick.sceneId) : undefined
                                        if (!url) return null
                                        const order = validPicks.indexOf(pick) + 1
                                        return (
                                            <div key={pick.key} className="w-[92px] shrink-0 rounded-md border border-border/60 p-1" title={scene ? scene.name : fileNameOf(url)}>
                                                <div className="relative">
                                                    <img src={imageSrc(url)} alt="" decoding="async" className="aspect-[2/3] w-full rounded object-cover" />
                                                    <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] font-bold text-white">{order}</span>
                                                    <button type="button" disabled={building} onClick={() => removePick(pick.key)}
                                                        className="absolute right-1 top-1 rounded bg-black/70 p-0.5 text-white hover:bg-destructive"
                                                        aria-label={t('scene.cover.remove', '빼기')}>
                                                        <X className="h-3 w-3" />
                                                    </button>
                                                    {scene && scene.images.length > 1 && (
                                                        <button type="button" disabled={building} onClick={() => cycleImage(index)}
                                                            className="absolute bottom-1 right-1 flex items-center gap-0.5 rounded bg-black/70 px-1 py-0.5 text-[10px] text-white hover:bg-primary"
                                                            title={t('scene.cover.cycle', '이 씬의 다른 이미지로')}>
                                                            <RefreshCw className="h-3 w-3" />
                                                            {coverCandidates(scene.images).findIndex(item => item.url === url) + 1}/{scene.images.length}
                                                        </button>
                                                    )}
                                                </div>
                                                <div className="mt-1 flex items-center gap-0.5">
                                                    <button type="button" disabled={building || index === 0} onClick={() => movePick(index, -1)}
                                                        className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-30" aria-label="←">
                                                        <ArrowLeft className="h-3 w-3" />
                                                    </button>
                                                    <Input
                                                        value={pick.seconds}
                                                        onChange={event => setPickSeconds(index, event.target.value)}
                                                        placeholder={`${settings.holdSeconds}s`}
                                                        disabled={building}
                                                        className="h-6 flex-1 px-1 text-center text-[11px]"
                                                        title={t('scene.cover.pickSeconds', '이 장면만 머무는 시간(초) · 비우면 기본')}
                                                    />
                                                    <button type="button" disabled={building || index === picks.length - 1} onClick={() => movePick(index, 1)}
                                                        className="rounded p-0.5 text-muted-foreground hover:bg-muted disabled:opacity-30" aria-label="→">
                                                        <ArrowRight className="h-3 w-3" />
                                                    </button>
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            )}
                        </div>

                        {/* 미리보기 */}
                        {result && (
                            <div className="grid gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <span>
                                        <b>{formatBytes(result.bytes.length)}</b>
                                        {' · '}{result.width}×{result.height}
                                        {' · '}{t('scene.cover.resultQuality', '화질 {{q}}', { q: result.step.quality })}
                                        {' · '}{result.step.fps}fps · {t('scene.cover.resultFrames', '{{n}}프레임', { n: result.frames })}
                                        {result.step.scale < 1 && ` · ${t('scene.cover.resultScaled', '크기 {{p}}%로 줄임', { p: Math.round(result.step.scale * 100) })}`}
                                    </span>
                                    {result.overTarget && (
                                        <span className="text-destructive">{t('scene.cover.overTarget', '목표 용량까지 못 줄였어요 · 장면 수나 시간을 줄여 보세요')}</span>
                                    )}
                                </div>
                                <img src={result.url} alt="" className="mx-auto max-h-[360px] rounded border border-border/60" />
                            </div>
                        )}
                    </div>

                    {/* 오른쪽: 설정 */}
                    <div className="grid content-start gap-4">
                        <div className="grid gap-2">
                            <Label>{t('scene.cover.size', '크기')}</Label>
                            <div className="grid grid-cols-2 gap-1.5">
                                {COVER_SIZE_PRESETS.map(preset => (
                                    <button key={preset.id} type="button" disabled={building} className={cn(chipClass(settings.presetId === preset.id), 'text-left')}
                                        onClick={() => setSettings({ presetId: preset.id })}>
                                        {preset.label}
                                        <span className="block text-[10px] opacity-70">{preset.help}</span>
                                    </button>
                                ))}
                            </div>
                            <div className="flex gap-1.5">
                                <button type="button" disabled={building} className={cn(chipClass(settings.fit === 'cover'), 'flex-1')} onClick={() => setSettings({ fit: 'cover' })}>
                                    {t('scene.cover.fitCover', '꽉 채우기')}
                                </button>
                                <button type="button" disabled={building} className={cn(chipClass(settings.fit === 'contain'), 'flex-1')} onClick={() => setSettings({ fit: 'contain' })}>
                                    {t('scene.cover.fitContain', '전부 보이기')}
                                </button>
                            </div>
                        </div>

                        <div className="grid gap-2">
                            <Label>
                                {t('scene.cover.transition', '전환 효과')}
                                <span className="ml-2 text-xs font-normal text-muted-foreground">{t('scene.cover.transitionCount', '{{n}}종', { n: COVER_TRANSITIONS.length })}</span>
                            </Label>
                            <div className="grid max-h-[220px] gap-2 overflow-y-auto rounded-lg border border-border/60 p-2">
                                {COVER_TRANSITION_GROUPS.map(group => (
                                    <div key={group} className="grid gap-1">
                                        <span className="text-[10px] font-semibold text-muted-foreground">{t(`scene.cover.group.${group}`, group)}</span>
                                        <div className="flex flex-wrap gap-1">
                                            {COVER_TRANSITIONS.filter(item => item.group === group).map(item => (
                                                <button key={item.id} type="button" disabled={building} className={chipClass(settings.transition === item.id)}
                                                    onClick={() => setSettings({ transition: item.id as CoverTransition })}>
                                                    {t(`scene.cover.tr.${item.id}`, item.label)}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                ))}
                            </div>
                            {settings.transition !== 'cut' && (
                                <div className="grid gap-1">
                                    <span className="text-xs text-muted-foreground">{t('scene.cover.transitionSeconds', '전환 시간 {{s}}초', { s: settings.transitionSeconds.toFixed(1) })}</span>
                                    <Slider value={[settings.transitionSeconds]} min={0.3} max={2} step={0.1} disabled={building}
                                        onValueChange={(value: number[]) => setSettings({ transitionSeconds: value[0] })} />
                                </div>
                            )}
                            <div className="grid gap-1">
                                <span className="text-xs text-muted-foreground">{t('scene.cover.holdSeconds', '장면당 머무는 시간 {{s}}초', { s: settings.holdSeconds.toFixed(1) })}</span>
                                <Slider value={[settings.holdSeconds]} min={0.5} max={6} step={0.1} disabled={building}
                                    onValueChange={(value: number[]) => setSettings({ holdSeconds: value[0] })} />
                            </div>
                            <label className="flex items-center justify-between gap-3 text-xs">
                                <span>{t('scene.cover.loop', '끝에서 첫 장면으로 자연스럽게 이어지기')}</span>
                                <Switch checked={settings.loop} disabled={building} onChange={event => setSettings({ loop: event.target.checked })} />
                            </label>
                        </div>

                        <div className="grid gap-2">
                            <Label>{t('scene.cover.motion', '장면 움직임')}</Label>
                            <div className="flex flex-wrap gap-1.5">
                                {MOTIONS.map(item => (
                                    <button key={item.id} type="button" disabled={building} className={chipClass(settings.motion === item.id)}
                                        onClick={() => setSettings({ motion: item.id })}>
                                        {t(`scene.cover.mo.${item.id}`, item.label)}
                                    </button>
                                ))}
                            </div>
                            <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-2.5 py-2 text-xs">
                                <span>
                                    {t('scene.cover.live', '라이브 흔들림')}
                                    <span className="block text-[10px] text-muted-foreground">{t('scene.cover.liveHelp', '그림은 그대로 · 화면만 손에 든 폰처럼 아주 살짝 흔들려요')}</span>
                                </span>
                                <Switch checked={settings.live} disabled={building} onChange={event => setSettings({ live: event.target.checked })} />
                            </label>
                            {settings.live && (
                                <div className="grid gap-1">
                                    <span className="text-xs text-muted-foreground">{t('scene.cover.liveStrength', '흔들림 세기 {{n}}%', { n: Math.round(settings.liveStrength * 100) })}</span>
                                    <Slider value={[Math.round(settings.liveStrength * 100)]} min={5} max={100} step={5} disabled={building}
                                        onValueChange={(value: number[]) => setSettings({ liveStrength: value[0] / 100 })} />
                                </div>
                            )}
                            <Label className="pt-1">{t('scene.cover.overlay', '덧씌우기')}</Label>
                            <div className="flex flex-wrap gap-1.5">
                                <button type="button" disabled={building} className={chipClass(settings.vignette)} onClick={() => setSettings({ vignette: !settings.vignette })}>
                                    {t('scene.cover.vignette', '비네트')}
                                </button>
                                <button type="button" disabled={building} className={chipClass(settings.glow)} onClick={() => setSettings({ glow: !settings.glow })}>
                                    {t('scene.cover.glow', '글로우')}
                                </button>
                                <button type="button" disabled={building} className={chipClass(settings.shine)} onClick={() => setSettings({ shine: !settings.shine })}>
                                    {t('scene.cover.shine', '샤인 스윕')}
                                </button>
                            </div>
                        </div>

                        <div className="grid gap-2">
                            <Label>{t('scene.cover.compress', '압축')}</Label>
                            <div className="flex flex-wrap gap-1.5">
                                {COVER_TARGET_MB.map(mb => (
                                    <button key={mb} type="button" disabled={building} className={chipClass(settings.targetMb === mb)}
                                        onClick={() => setSettings({ targetMb: mb })}>
                                        {mb > 0 ? t('scene.cover.target', '{{mb}}MB 이하', { mb }) : t('scene.cover.noTarget', '제한 없음')}
                                    </button>
                                ))}
                            </div>
                            <div className="grid gap-1">
                                <span className="text-xs text-muted-foreground">{t('scene.cover.quality', '시작 화질 {{q}}', { q: settings.quality })}</span>
                                <Slider value={[settings.quality]} min={50} max={100} step={1} disabled={building}
                                    onValueChange={(value: number[]) => setSettings({ quality: value[0] })} />
                            </div>
                            <div className="flex gap-1.5">
                                {FPS_CHOICES.map(item => (
                                    <button key={item.fps} type="button" disabled={building} className={cn(chipClass(settings.fps === item.fps), 'flex-1')}
                                        onClick={() => setSettings({ fps: item.fps })}>
                                        {t(`scene.cover.fps${item.fps}`, item.label)}
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                                {t('scene.cover.compressHelp', '목표 용량을 넘으면 화질 → 프레임 수 → 크기 순으로 줄여서 다시 만들어요.')}
                            </p>
                        </div>

                        <div className="grid gap-2">
                            {status && <span className="text-xs text-muted-foreground">{status}</span>}
                            {building ? (
                                <Button variant="outline" onClick={() => { cancelRef.current = true }}>
                                    <Square className="mr-2 h-4 w-4" />
                                    {t('scene.cover.stop', '멈추기')}
                                    <Loader2 className="ml-2 h-4 w-4 animate-spin" />
                                </Button>
                            ) : (
                                <Button onClick={() => void handleBuild()} disabled={validPicks.length === 0}>
                                    <Sparkles className="mr-2 h-4 w-4" />
                                    {result ? t('scene.cover.rebuild', '다시 만들기') : t('scene.cover.build', '표지 만들기')}
                                </Button>
                            )}
                            <Button variant="outline" onClick={() => void handleSave()} disabled={!result || building}>
                                <Save className="mr-2 h-4 w-4" />
                                {t('scene.cover.save', 'WebP 저장')}
                            </Button>
                        </div>
                    </div>
                </div>
    )
}
