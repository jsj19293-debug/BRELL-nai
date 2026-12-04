/**
 * 씬 모드 → 움직이는 WebP 표지 만들기.
 * 장면 사이 전환(디졸브 · 페이드 · 와이프 …), 장면이 떠 있는 동안의 움직임(켄번스 · 팬 · 숨쉬기),
 * 덧씌우는 효과(비네트 · 글로우 · 샤인)와 목표 용량에 맞춘 압축을 담당한다.
 * 시간표 · 이징 · 움직임 계산은 순수 함수이고, 그리기는 캔버스 2D 컨텍스트를 받아서 한다.
 */

export const COVER_TRANSITION_GROUPS = ['기본', '와이프 · 열림', '밀기 · 슬라이드', '줌 · 회전', '빛 · 필름', '특수'] as const
export type CoverTransitionGroup = typeof COVER_TRANSITION_GROUPS[number]

/** 장면 사이 전환. 그리는 법은 webp-cover-draw.ts 에 같은 id 로 있다 */
export const COVER_TRANSITIONS = [
    { id: 'cut', label: '컷', group: '기본' },
    { id: 'dissolve', label: '디졸브', group: '기본' },
    { id: 'fadeBlack', label: '블랙 페이드', group: '기본' },
    { id: 'fadeWhite', label: '화이트 페이드', group: '기본' },
    { id: 'zoomDissolve', label: '줌 디졸브', group: '기본' },
    { id: 'blurDissolve', label: '블러 디졸브', group: '기본' },
    { id: 'lightDissolve', label: '빛 디졸브', group: '기본' },
    { id: 'chromaDissolve', label: '색번짐 디졸브', group: '기본' },

    { id: 'softWipe', label: '와이프 →', group: '와이프 · 열림' },
    { id: 'wipeLeft', label: '와이프 ←', group: '와이프 · 열림' },
    { id: 'wipeDown', label: '와이프 ↓', group: '와이프 · 열림' },
    { id: 'wipeUp', label: '와이프 ↑', group: '와이프 · 열림' },
    { id: 'wipeDiagonal', label: '대각선 와이프', group: '와이프 · 열림' },
    { id: 'clockWipe', label: '시계 와이프', group: '와이프 · 열림' },
    { id: 'irisOpen', label: '원형 열림', group: '와이프 · 열림' },
    { id: 'irisClose', label: '원형 닫힘', group: '와이프 · 열림' },
    { id: 'heartOpen', label: '하트 열림', group: '와이프 · 열림' },
    { id: 'diamondOpen', label: '다이아 열림', group: '와이프 · 열림' },
    { id: 'doorHorizontal', label: '좌우 문열림', group: '와이프 · 열림' },
    { id: 'doorVertical', label: '상하 문열림', group: '와이프 · 열림' },
    { id: 'blindsHorizontal', label: '가로 블라인드', group: '와이프 · 열림' },
    { id: 'blindsVertical', label: '세로 블라인드', group: '와이프 · 열림' },
    { id: 'checker', label: '체커보드', group: '와이프 · 열림' },

    { id: 'pushLeft', label: '밀기 ←', group: '밀기 · 슬라이드' },
    { id: 'pushRight', label: '밀기 →', group: '밀기 · 슬라이드' },
    { id: 'pushUp', label: '밀기 ↑', group: '밀기 · 슬라이드' },
    { id: 'pushDown', label: '밀기 ↓', group: '밀기 · 슬라이드' },
    { id: 'coverLeft', label: '덮기', group: '밀기 · 슬라이드' },
    { id: 'revealLeft', label: '걷어내기', group: '밀기 · 슬라이드' },
    { id: 'whipPan', label: '휩 팬', group: '밀기 · 슬라이드' },

    { id: 'zoomThrough', label: '줌 스루', group: '줌 · 회전' },
    { id: 'zoomOut', label: '줌 아웃', group: '줌 · 회전' },
    { id: 'spin', label: '회전 줌', group: '줌 · 회전' },

    { id: 'flash', label: '플래시', group: '빛 · 필름' },
    { id: 'lightLeak', label: '라이트 리크', group: '빛 · 필름' },
    { id: 'filmBurn', label: '필름 번', group: '빛 · 필름' },

    { id: 'pixelDissolve', label: '픽셀 디졸브', group: '특수' },
    { id: 'mosaic', label: '모자이크', group: '특수' },
    { id: 'glitch', label: '글리치', group: '특수' },
    { id: 'inkSpread', label: '잉크 번짐', group: '특수' },
    { id: 'cloudDissolve', label: '구름 디졸브', group: '특수' },
    { id: 'lumaDissolve', label: '밝은 곳부터', group: '특수' },
] as const satisfies ReadonlyArray<{ id: string; label: string; group: CoverTransitionGroup }>

export type CoverTransition = typeof COVER_TRANSITIONS[number]['id']
export type CoverMotion = 'none' | 'zoomIn' | 'zoomOut' | 'panLeft' | 'panRight' | 'breathe'
export type CoverFit = 'cover' | 'contain'


export interface CoverSizePreset {
    id: string
    label: string
    help: string
    width: number
    height: number
}

/** 바베 = 2:3 (가이드 권장 512×768), 에덴 = 3:4 */
export const COVER_SIZE_PRESETS: readonly CoverSizePreset[] = [
    { id: 'babe', label: '바베 2:3', help: '512×768 · 가이드 권장', width: 512, height: 768 },
    { id: 'babe-hd', label: '바베 2:3 HD', help: '832×1248', width: 832, height: 1248 },
    { id: 'eden', label: '에덴 3:4', help: '768×1024', width: 768, height: 1024 },
    { id: 'eden-hd', label: '에덴 3:4 HD', help: '960×1280', width: 960, height: 1280 },
]

/** 목표 용량 (MB). 0 = 제한 없음 */
export const COVER_TARGET_MB: readonly number[] = [10, 5, 3, 1, 0]

export const COVER_MIN_FRAME_MS = 20 // 브라우저는 10ms 이하 프레임을 100ms 로 늘려 버린다

export function clamp01(value: number): number {
    return value <= 0 ? 0 : value >= 1 ? 1 : value
}

/** 부드럽게 시작해서 부드럽게 멈추는 곡선 */
export function smoothstep(value: number): number {
    const t = clamp01(value)
    return t * t * (3 - 2 * t)
}

/** smoothstep 보다 한 번 더 부드러운 곡선 (전환용) */
export function smootherstep(value: number): number {
    const t = clamp01(value)
    return t * t * t * (t * (t * 6 - 15) + 10)
}

export interface CoverTimelineOptions {
    /** 장면마다 머무는 시간 (ms) */
    holdMs: readonly number[]
    transition: CoverTransition
    transitionMs: number
    fps: number
    /** 마지막 장면에서 첫 장면으로 다시 전환하며 이어지게 */
    loop: boolean
    /** 머무는 동안에도 움직이는 효과(모션 · 라이브 · 샤인)가 있으면 true → 머무는 구간도 fps 로 쪼갠다 */
    animatedHold: boolean
}

export interface CoverFrame {
    /** 앞 장면 */
    a: number
    /** 전환 중일 때 뒤 장면, 머무는 중이면 null */
    b: number | null
    /** 전환 진행도 0~1 (이징 적용 전) */
    mix: number
    /** 앞 · 뒤 장면이 화면에 떠 있는 전체 시간 중 진행도 0~1 (모션용) */
    pa: number
    pb: number
    /** 머무는 구간 진행도 0~1 (샤인용), 전환 중이면 null */
    hold: number | null
    /** 앞 · 뒤 장면이 화면에 떠 있는 전체 시간 (ms) — 라이브 흔들림 주기를 맞추는 데 쓴다 */
    spanA: number
    spanB: number
    durationMs: number
}

interface Segment {
    kind: 'hold' | 'trans'
    a: number
    b: number | null
    start: number
    end: number
}

/**
 * 장면 n개의 프레임 시간표를 만든다.
 * 머무는 구간은 움직임이 없으면 1프레임, 있으면 fps 로 쪼갠다. 전환은 언제나 fps 로 쪼갠다 (컷은 전환 없음).
 * 반복(loop)일 때는 마지막 → 첫 장면 전환까지 넣고, 첫 장면의 움직임이 그 전환에서 그대로 이어지게 맞춘다.
 */
export function planCoverTimeline(options: CoverTimelineOptions): CoverFrame[] {
    const n = options.holdMs.length
    if (n === 0) return []
    const fps = Math.min(30, Math.max(4, options.fps || 15))
    const step = 1000 / fps
    const transMs = options.transition === 'cut' || n < 2 ? 0 : Math.max(0, options.transitionMs)
    const holds = options.holdMs.map(ms => Math.max(COVER_MIN_FRAME_MS * 2, ms || 0))

    const segments: Segment[] = []
    let t = 0
    for (let i = 0; i < n; i++) {
        segments.push({ kind: 'hold', a: i, b: null, start: t, end: t + holds[i] })
        t += holds[i]
        const hasNext = i < n - 1 || (options.loop && n > 1)
        if (transMs > 0 && hasNext) {
            segments.push({ kind: 'trans', a: i, b: (i + 1) % n, start: t, end: t + transMs })
            t += transMs
        }
    }
    const total = t

    // 장면마다 화면에 떠 있는 구간: 들어오는 전환 시작 ~ 나가는 전환 끝
    const span = Array.from({ length: n }, (_, i) => {
        const hold = segments.find(segment => segment.kind === 'hold' && segment.a === i)!
        const into = segments.find(segment => segment.kind === 'trans' && segment.b === i)
        const out = segments.find(segment => segment.kind === 'trans' && segment.a === i)
        let inStart = into ? into.start : hold.start
        if (into && i === 0) inStart = -transMs // 반복: 첫 장면은 끝의 전환에서 먼저 들어온다
        const outEnd = out ? out.end : hold.end
        return { inStart, outEnd }
    })
    const progressOf = (index: number, time: number) => {
        const { inStart, outEnd } = span[index]
        // 반복에서 끝 전환으로 들어오는 첫 장면은 시간을 한 바퀴 앞당겨 계산한다
        const local = index === 0 && time > span[0].outEnd ? time - total : time
        return clamp01((local - inStart) / Math.max(1, outEnd - inStart))
    }
    const spanOf = (index: number) => span[index].outEnd - span[index].inStart

    // 프레임 경계를 누적 시간에서 반올림해 길이 오차가 쌓이지 않게 한다
    const frames: CoverFrame[] = []
    let emitted = 0
    const push = (frame: Omit<CoverFrame, 'durationMs'>, endTime: number) => {
        const end = Math.round(endTime)
        const durationMs = Math.max(COVER_MIN_FRAME_MS, end - emitted)
        emitted = Math.max(end, emitted + durationMs)
        frames.push({ ...frame, durationMs })
    }

    for (const segment of segments) {
        const length = segment.end - segment.start
        const count = segment.kind === 'hold' && !options.animatedHold
            ? 1
            : Math.max(segment.kind === 'trans' ? 2 : 1, Math.round(length / step))
        for (let k = 0; k < count; k++) {
            const u = (k + 0.5) / count
            const time = segment.start + u * length
            const endTime = segment.start + ((k + 1) / count) * length
            if (segment.kind === 'hold') {
                push({
                    a: segment.a, b: null, mix: 0, pa: progressOf(segment.a, time), pb: 0,
                    hold: count === 1 ? 0.5 : u, spanA: spanOf(segment.a), spanB: 0,
                }, endTime)
            } else {
                push({
                    a: segment.a,
                    b: segment.b,
                    mix: u,
                    pa: progressOf(segment.a, time),
                    pb: progressOf(segment.b!, time),
                    hold: null,
                    spanA: spanOf(segment.a),
                    spanB: spanOf(segment.b!),
                }, endTime)
            }
        }
    }
    return frames
}

export interface MotionTransform {
    /** 1 = 원래 크기 */
    scale: number
    /** 캔버스 너비 · 높이 대비 이동 비율 */
    dx: number
    dy: number
    /** 회전 (라디안) */
    rotate: number
}

const ZOOM = 0.08
const PAN = 0.035

/** 장면이 떠 있는 동안의 움직임. p = 그 장면이 떠 있는 전체 시간 중 진행도 */
export function motionTransform(motion: CoverMotion, p: number): MotionTransform {
    const t = clamp01(p)
    switch (motion) {
        case 'zoomIn': return { scale: 1 + ZOOM * t, dx: 0, dy: 0, rotate: 0 }
        case 'zoomOut': return { scale: 1 + ZOOM * (1 - t), dx: 0, dy: 0, rotate: 0 }
        case 'panLeft': return { scale: 1 + ZOOM, dx: PAN * (1 - 2 * t), dy: 0, rotate: 0 }
        case 'panRight': return { scale: 1 + ZOOM, dx: -PAN * (1 - 2 * t), dy: 0, rotate: 0 }
        case 'breathe': return { scale: 1 + 0.03 * (0.5 - 0.5 * Math.cos(2 * Math.PI * t)), dx: 0, dy: 0, rotate: 0 }
        default: return { scale: 1, dx: 0, dy: 0, rotate: 0 }
    }
}

/** 라이브 흔들림 세기 기본값 (1 = 최대) */
export const LIVE_DEFAULT_STRENGTH = 0.3

/** 라이브 흔들림: 흔들려도 가장자리가 비지 않게 세기만큼 키워 둔다 */
export function liveOverscan(strength: number): number {
    return 1 + 0.045 * Math.min(1, Math.max(0, strength))
}
/** 라이브 흔들림 한 주기의 목표 길이 */
const LIVE_PERIOD_MS = 3000

const wave = (t: number, parts: ReadonlyArray<readonly [number, number, number]>) =>
    parts.reduce((sum, [amp, harmonic, phase]) => sum + amp * Math.sin(2 * Math.PI * harmonic * t + phase), 0)

/**
 * 라이브 흔들림: 그림은 그대로 두고 그림 전체만 손에 든 폰 화면처럼 아주 살짝 흔든다.
 * 이동은 너비의 ±0.6% 안팎, 회전은 ±0.25° 안팎. 장면이 떠 있는 시간 안에 정수 번 돌아서
 * 반복(loop)할 때 끊기지 않는다.
 */
export function liveShake(p: number, spanMs: number, strength = 1): MotionTransform {
    const k = Math.min(1, Math.max(0, strength))
    const cycles = Math.max(1, Math.round(spanMs / LIVE_PERIOD_MS))
    const t = clamp01(p) * cycles
    return {
        scale: 1 + k * wave(t, [[0.0035, 1, 0.8]]),
        dx: k * wave(t, [[0.0034, 1, 0.3], [0.0017, 2, 1.7], [0.0007, 5, 0.2]]),
        dy: k * wave(t, [[0.0026, 1, 2.1], [0.0013, 3, 0.5], [0.0005, 6, 1.1]]),
        rotate: k * wave(t, [[0.0038, 1, 1.0], [0.0021, 2, 2.4]]),
    }
}

/** 움직임 두 개를 합친다 (배율은 곱하고 이동 · 회전은 더한다) */
export function combineMotion(a: MotionTransform, b: MotionTransform): MotionTransform {
    return { scale: a.scale * b.scale, dx: a.dx + b.dx, dy: a.dy + b.dy, rotate: a.rotate + b.rotate }
}

/** 샤인(빛줄기)의 가로 위치 0~1 밖이면 안 보임. 머무는 구간 20%~80% 사이에 한 번 지나간다 */
export function shinePosition(hold: number | null): number | null {
    if (hold === null) return null
    if (hold < 0.2 || hold > 0.8) return null
    return -0.35 + 1.7 * smoothstep((hold - 0.2) / 0.6)
}

export interface CompressStep {
    quality: number
    fps: number
    scale: number
}

/**
 * 목표 용량을 넘었을 때 다음에 시도할 설정. 화질을 10씩(최저 40) → 프레임 수(최저 8fps) → 크기 85% 순으로 줄인다.
 * 더 줄일 수 없으면 null.
 */
export function nextCompressStep(current: CompressStep, animated: boolean): CompressStep | null {
    if (current.quality > 40) return { ...current, quality: Math.max(40, current.quality - 10) }
    if (animated && current.fps > 8) return { ...current, fps: Math.max(8, Math.round(current.fps * 0.66)) }
    if (current.scale > 0.5) return { ...current, scale: Math.round(current.scale * 0.85 * 100) / 100 }
    return null
}

/** 짝수 크기로 맞춘다 (일부 디코더가 홀수 크기에서 테두리가 흔들린다) */
export function scaledSize(width: number, height: number, scale: number): { width: number; height: number } {
    const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2)
    return { width: even(width), height: even(height) }
}

/** 씬의 이미지를 표지 후보 순서로: 즐겨찾기 먼저, 그다음 최신 순 */
export function coverCandidates<T extends { timestamp: number; isFavorite: boolean }>(images: readonly T[]): T[] {
    return [...images].sort((a, b) => (Number(b.isFavorite) - Number(a.isFavorite)) || (b.timestamp - a.timestamp))
}
