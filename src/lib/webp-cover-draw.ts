/**
 * WebP 표지 한 프레임 그리기: 장면 이미지 맞추기 · 움직임 · 라이브 흔들림 · 전환 42종 · 덧씌우기.
 * 캔버스 2D 만 쓴다 (WebView2 · WKWebView 공통). ctx.filter 가 없는 환경에서는 흐림이 빠진 비슷한 전환으로 그린다.
 */
import {
    clamp01, combineMotion, liveOverscan, liveShake, motionTransform, shinePosition, smootherstep, smoothstep,
    type CoverFit, type CoverFrame, type CoverMotion, type CoverTransition, type MotionTransform,
} from './webp-cover'

export interface CoverDrawOptions {
    width: number
    height: number
    fit: CoverFit
    transition: CoverTransition
    motion: CoverMotion
    /** 라이브 흔들림 */
    live: boolean
    /** 라이브 흔들림 세기 0~1 */
    liveStrength: number
    vignette: boolean
    glow: boolean
    shine: boolean
}

type Ctx = CanvasRenderingContext2D
type Source = CanvasImageSource & { width: number; height: number }

/** 프레임마다 다시 쓰는 보조 캔버스와 노이즈 */
export interface CoverDrawKit {
    layer: HTMLCanvasElement
    temp: HTMLCanvasElement
    small: HTMLCanvasElement
    noise: Map<string, Float32Array>
}

export function makeCoverCanvas(width: number, height: number): HTMLCanvasElement {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    return canvas
}

export function makeCoverKit(): CoverDrawKit {
    return { layer: makeCoverCanvas(2, 2), temp: makeCoverCanvas(2, 2), small: makeCoverCanvas(2, 2), noise: new Map() }
}

export function resizeCoverKit(kit: CoverDrawKit, width: number, height: number) {
    for (const canvas of [kit.layer, kit.temp]) {
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width
            canvas.height = height
        }
    }
}

export function releaseCoverKit(kit: CoverDrawKit) {
    for (const canvas of [kit.layer, kit.temp, kit.small]) canvas.width = canvas.height = 0
    kit.noise.clear()
}

const ctx2d = (canvas: HTMLCanvasElement) => canvas.getContext('2d')!
const supportsFilter = (ctx: Ctx) => typeof (ctx as { filter?: unknown }).filter === 'string'
const bell = (m: number) => Math.sin(Math.PI * clamp01(m)) // 가운데서 1, 양끝 0

/** 장면 하나를 맞춰 그리는 함수. extra 는 전환이 덧붙이는 확대 · 이동(캔버스 비율) · 회전 */
type DrawSlide = (target: Ctx, extra?: Partial<MotionTransform>) => void

function slideDrawer(image: Source, transform: MotionTransform, options: CoverDrawOptions): DrawSlide {
    const { width, height } = options
    const base = options.fit === 'cover'
        ? Math.max(width / image.width, height / image.height)
        : Math.min(width / image.width, height / image.height)
    return (target, extra = {}) => {
        const scale = base * transform.scale * (extra.scale ?? 1)
        const w = image.width * scale
        const h = image.height * scale
        target.save()
        target.translate(width / 2 + (transform.dx + (extra.dx ?? 0)) * width, height / 2 + (transform.dy + (extra.dy ?? 0)) * height)
        const rotate = transform.rotate + (extra.rotate ?? 0)
        if (rotate) target.rotate(rotate)
        target.imageSmoothingQuality = 'high'
        target.drawImage(image, -w / 2, -h / 2, w, h)
        target.restore()
    }
}

function clear(ctx: Ctx, width: number, height: number, color = '#000') {
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.filter = 'none'
    ctx.fillStyle = color
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
}

/** 보조 캔버스(layer)에 B를 그리고 마스크(흰색 = 보임)로 잘라서 ctx 위에 얹는다 */
function maskedOver(ctx: Ctx, kit: CoverDrawKit, w: number, h: number, draw: DrawSlide, mask: (m: Ctx) => void) {
    // 마스크는 temp 에 따로 그린 뒤 한 번에 잘라낸다 (도형 여러 개를 그려도 서로 지우지 않게)
    const temp = ctx2d(kit.temp)
    temp.save()
    temp.globalCompositeOperation = 'source-over'
    temp.clearRect(0, 0, w, h)
    temp.fillStyle = '#fff'
    mask(temp)
    temp.restore()
    const layer = ctx2d(kit.layer)
    layer.save()
    layer.globalCompositeOperation = 'source-over'
    layer.clearRect(0, 0, w, h)
    draw(layer)
    layer.globalCompositeOperation = 'destination-in'
    layer.drawImage(kit.temp, 0, 0)
    layer.restore()
    ctx.drawImage(kit.layer, 0, 0)
}

/** 방향이 있는 부드러운 와이프 마스크. (ux, uy) = 진행 방향 */
function wipeMask(m: number, w: number, h: number, ux: number, uy: number, soft = 0.25) {
    return (mask: Ctx) => {
        const length = Math.abs(ux) * w + Math.abs(uy) * h
        const cx = w / 2
        const cy = h / 2
        const x0 = cx - (ux * length) / 2
        const y0 = cy - (uy * length) / 2
        const gradient = mask.createLinearGradient(x0, y0, x0 + ux * length, y0 + uy * length)
        const edge = m * (1 + soft) - soft
        const alphaAt = (x: number) => clamp01((edge + soft - x) / soft)
        const s0 = clamp01(edge)
        const s1 = clamp01(edge + soft)
        gradient.addColorStop(s0, `rgba(255,255,255,${alphaAt(s0)})`)
        gradient.addColorStop(Math.max(s0, s1), `rgba(255,255,255,${alphaAt(s1)})`)
        mask.fillStyle = gradient
        mask.fillRect(0, 0, w, h)
    }
}

/** 도형 마스크를 흐리게 그려 경계를 부드럽게 */
function softShape(mask: Ctx, softPx: number, path: () => void) {
    if (supportsFilter(mask)) mask.filter = `blur(${softPx.toFixed(1)}px)`
    mask.beginPath()
    path()
    mask.fill()
    mask.filter = 'none'
}

function heartPath(mask: Ctx, cx: number, cy: number, size: number) {
    // 하트 곡선: x = 16 sin³t, y = 13 cos t − 5 cos 2t − 2 cos 3t − cos 4t
    const k = size / 17
    for (let i = 0; i <= 64; i++) {
        const t = (i / 64) * Math.PI * 2
        const x = 16 * Math.sin(t) ** 3
        const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)
        if (i === 0) mask.moveTo(cx + x * k, cy - y * k)
        else mask.lineTo(cx + x * k, cy - y * k)
    }
    mask.closePath()
}

// ─── 노이즈 (전환마다 같은 무늬가 나오게 고정 시드) ────────────────────────────

function hash(x: number, y: number, seed: number) {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0
    h = Math.imul(h ^ (h >>> 13), 1274126177)
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

function valueNoise(x: number, y: number, seed: number) {
    const xi = Math.floor(x)
    const yi = Math.floor(y)
    const fx = smoothstep(x - xi)
    const fy = smoothstep(y - yi)
    const a = hash(xi, yi, seed)
    const b = hash(xi + 1, yi, seed)
    const c = hash(xi, yi + 1, seed)
    const d = hash(xi + 1, yi + 1, seed)
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

/** 저해상도 노이즈 필드 (0~1). kind: cloud = 부드러운 여러 겹, cells = 칸마다 무작위, ink = 가운데서 퍼짐 */
function noiseField(kit: CoverDrawKit, kind: 'cloud' | 'cells' | 'ink', fw: number, fh: number): Float32Array {
    const key = `${kind}:${fw}x${fh}`
    const cached = kit.noise.get(key)
    if (cached) return cached
    const field = new Float32Array(fw * fh)
    for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
            let value: number
            if (kind === 'cells') {
                value = hash(x, y, 7)
            } else {
                const u = x / fw
                const v = y / fh
                const cloud = (valueNoise(u * 4, v * 4, 11) * 0.55 + valueNoise(u * 9, v * 9, 23) * 0.3 + valueNoise(u * 20, v * 20, 37) * 0.15)
                if (kind === 'cloud') {
                    value = cloud
                } else {
                    const dist = Math.hypot(u - 0.5, (v - 0.5) * (fh / fw)) / 0.75
                    value = dist * 0.65 + cloud * 0.35
                }
            }
            field[y * fw + x] = value
        }
    }
    // 0~1 로 다시 펼친다
    let min = Infinity
    let max = -Infinity
    for (const value of field) { if (value < min) min = value; if (value > max) max = value }
    for (let i = 0; i < field.length; i++) field[i] = (field[i] - min) / Math.max(1e-6, max - min)
    kit.noise.set(key, field)
    return field
}

/** 저해상도 알파 마스크를 small 캔버스에 만들어 크게 늘려 쓴다 */
function fieldMask(kit: CoverDrawKit, fw: number, fh: number, alphaAt: (index: number) => number, smooth: boolean) {
    const small = kit.small
    if (small.width !== fw || small.height !== fh) {
        small.width = fw
        small.height = fh
    }
    const sctx = ctx2d(small)
    const data = sctx.createImageData(fw, fh)
    for (let i = 0; i < fw * fh; i++) {
        data.data[i * 4] = 255
        data.data[i * 4 + 1] = 255
        data.data[i * 4 + 2] = 255
        data.data[i * 4 + 3] = Math.round(clamp01(alphaAt(i)) * 255)
    }
    sctx.putImageData(data, 0, 0)
    return (mask: Ctx, w: number, h: number) => {
        mask.imageSmoothingEnabled = smooth
        mask.drawImage(small, 0, 0, w, h)
        mask.imageSmoothingEnabled = true
    }
}

/** 이미 그려진 그림(src)을 빨강 · 초록 · 파랑으로 나눠 좌우로 어긋나게 다시 그린다 */
function rgbSplit(ctx: Ctx, kit: CoverDrawKit, src: HTMLCanvasElement, w: number, h: number, offset: number) {
    const temp = ctx2d(kit.temp)
    clear(ctx, w, h)
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    // 어긋난 만큼 살짝 키워서 가장자리에 색 줄이 생기지 않게
    const o = Math.abs(offset)
    const oy = (o * h) / w
    for (const [color, dx] of [['#f00', -offset], ['#0f0', 0], ['#00f', offset]] as const) {
        temp.save()
        temp.globalCompositeOperation = 'source-over'
        temp.clearRect(0, 0, w, h)
        temp.drawImage(src, 0, 0)
        temp.globalCompositeOperation = 'multiply'
        temp.fillStyle = color
        temp.fillRect(0, 0, w, h)
        temp.restore()
        ctx.drawImage(kit.temp, dx - o, -oy, w + o * 2, h + oy * 2)
    }
    ctx.restore()
}

/** ctx 위에 그려진 것을 layer 로 옮겨 둔다 */
function snapshot(ctx: Ctx, kit: CoverDrawKit, w: number, h: number) {
    const layer = ctx2d(kit.layer)
    layer.save()
    layer.globalCompositeOperation = 'copy'
    layer.drawImage(ctx.canvas, 0, 0, w, h)
    layer.restore()
    return kit.layer
}

// ─── 전환 ───────────────────────────────────────────────────────────────

interface TransitionArgs {
    ctx: Ctx
    kit: CoverDrawKit
    w: number
    h: number
    A: DrawSlide
    B: DrawSlide
    /** 부드럽게 한 진행도 */
    m: number
    /** 그대로의 진행도 */
    raw: number
}

type TransitionDraw = (args: TransitionArgs) => void

const dissolve: TransitionDraw = ({ ctx, A, B, m }) => {
    A(ctx)
    ctx.globalAlpha = m
    B(ctx)
    ctx.globalAlpha = 1
}

const fadeThrough = (color: string): TransitionDraw => ({ ctx, w, h, A, B, m }) => {
    const first = m < 0.5
    ;(first ? A : B)(ctx)
    ctx.globalAlpha = first ? m * 2 : (1 - m) * 2
    ctx.fillStyle = color
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = 1
}

const wipe = (ux: number, uy: number): TransitionDraw => ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const n = Math.hypot(ux, uy)
    maskedOver(ctx, kit, w, h, B, wipeMask(m, w, h, ux / n, uy / n))
}

const shapeOpen = (shape: 'circle' | 'heart' | 'diamond'): TransitionDraw => ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const reach = Math.hypot(w, h) / 2
    const soft = Math.max(w, h) * 0.03
    maskedOver(ctx, kit, w, h, B, mask => softShape(mask, soft, () => {
        if (shape === 'circle') {
            mask.arc(w / 2, h / 2, m * (reach + soft * 2), 0, Math.PI * 2)
        } else if (shape === 'heart') {
            heartPath(mask, w / 2, h / 2 + h * 0.04, m * reach * 3.2 + 1)
        } else {
            const r = m * (w / 2 + h / 2) * 1.05 + 1
            mask.moveTo(w / 2, h / 2 - r)
            mask.lineTo(w / 2 + r, h / 2)
            mask.lineTo(w / 2, h / 2 + r)
            mask.lineTo(w / 2 - r, h / 2)
            mask.closePath()
        }
    }))
}

const irisClose: TransitionDraw = ({ ctx, kit, w, h, A, B, m }) => {
    // 가장자리부터 B가 들어오며 가운데로 닫힌다
    B(ctx)
    const reach = Math.hypot(w, h) / 2
    const soft = Math.max(w, h) * 0.03
    maskedOver(ctx, kit, w, h, A, mask => softShape(mask, soft, () => {
        mask.arc(w / 2, h / 2, Math.max(0.5, (1 - m) * (reach + soft * 2)), 0, Math.PI * 2)
    }))
}

const clockWipe: TransitionDraw = ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const r = Math.hypot(w, h)
    maskedOver(ctx, kit, w, h, B, mask => softShape(mask, Math.max(w, h) * 0.012, () => {
        if (m >= 0.999) { mask.rect(-10, -10, w + 20, h + 20); return }
        mask.moveTo(w / 2, h / 2)
        mask.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + m * Math.PI * 2)
        mask.closePath()
    }))
}

const door = (horizontal: boolean): TransitionDraw => ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const soft = Math.max(w, h) * 0.02
    maskedOver(ctx, kit, w, h, B, mask => softShape(mask, soft, () => {
        if (horizontal) {
            const half = (m * (w + soft * 4)) / 2
            mask.rect(w / 2 - half, -10, half * 2, h + 20)
        } else {
            const half = (m * (h + soft * 4)) / 2
            mask.rect(-10, h / 2 - half, w + 20, half * 2)
        }
    }))
}

const blinds = (horizontal: boolean): TransitionDraw => ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const count = 9
    maskedOver(ctx, kit, w, h, B, mask => softShape(mask, 1.5, () => {
        for (let k = 0; k < count; k++) {
            // 위(왼쪽) 줄부터 조금씩 늦게 열린다
            const local = clamp01(m * 1.35 - (k / count) * 0.35)
            if (horizontal) {
                const band = h / count
                mask.rect(-10, k * band, w + 20, band * local + (local > 0 ? 0.5 : 0))
            } else {
                const band = w / count
                mask.rect(k * band, -10, band * local + (local > 0 ? 0.5 : 0), h + 20)
            }
        }
    }))
}

const checker: TransitionDraw = ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const cols = 6
    const rows = Math.max(1, Math.round((cols * h) / w))
    const cw = w / cols
    const ch = h / rows
    maskedOver(ctx, kit, w, h, B, mask => {
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                // 대각선 순서 + 체크무늬 반 박자 차이
                const order = ((x + y) / (cols + rows - 2)) * 0.5 + ((x + y) % 2) * 0.25
                const alpha = smoothstep((m - order * 0.8) / 0.25)
                if (alpha <= 0) continue
                mask.globalAlpha = alpha
                mask.fillRect(Math.floor(x * cw), Math.floor(y * ch), Math.ceil(cw) + 1, Math.ceil(ch) + 1)
            }
        }
        mask.globalAlpha = 1
    })
}

const push = (ux: number, uy: number): TransitionDraw => ({ ctx, A, B, m }) => {
    // B가 A를 밀어낸다. (ux, uy) = 장면이 움직이는 방향
    A(ctx, { dx: ux * m, dy: uy * m })
    B(ctx, { dx: ux * (m - 1), dy: uy * (m - 1) })
}

const shadowEdge = (ctx: Ctx, x: number, h: number, w: number, side: 1 | -1, strength: number) => {
    const size = w * 0.06
    const gradient = ctx.createLinearGradient(x, 0, x + side * size, 0)
    gradient.addColorStop(0, `rgba(0,0,0,${0.45 * strength})`)
    gradient.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(Math.min(x, x + side * size), 0, size, h)
}

const coverLeft: TransitionDraw = ({ ctx, w, h, A, B, m }) => {
    A(ctx, { dx: -0.15 * m })
    ctx.fillStyle = `rgba(0,0,0,${0.35 * m})`
    ctx.fillRect(0, 0, w, h)
    const left = (1 - m) * w
    shadowEdge(ctx, left, h, w, -1, bell(m) + 0.2)
    B(ctx, { dx: 1 - m })
}

const revealLeft: TransitionDraw = ({ ctx, w, h, A, B, m }) => {
    B(ctx, { dx: 0.15 * (1 - m) })
    ctx.fillStyle = `rgba(0,0,0,${0.35 * (1 - m)})`
    ctx.fillRect(0, 0, w, h)
    A(ctx, { dx: -m })
    shadowEdge(ctx, (1 - m) * w, h, w, 1, bell(m) + 0.2)
}

const whipPan: TransitionDraw = ({ ctx, w, h, A, B, raw }) => {
    // 빠르게 휙 넘기며 가로로 번지는 잔상 (여러 번 겹쳐 그려 평균)
    const samples = 8
    const blur = 0.09 * bell(raw)
    clear(ctx, w, h)
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 1 / samples
    for (let i = 0; i < samples; i++) {
        const mm = smootherstep(clamp01(raw + (i / (samples - 1) - 0.5) * blur))
        const fast = smootherstep(mm) // 가운데에서 더 빠르게
        A(ctx, { dx: -fast })
        B(ctx, { dx: 1 - fast })
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
}

const zoomThrough: TransitionDraw = ({ ctx, A, B, m }) => {
    const filter = supportsFilter(ctx)
    if (filter) ctx.filter = `blur(${(m * 10).toFixed(2)}px)`
    A(ctx, { scale: 1 + 0.6 * m })
    if (filter) ctx.filter = `blur(${((1 - m) * 8).toFixed(2)}px)`
    ctx.globalAlpha = m
    B(ctx, { scale: 1.2 - 0.2 * m })
    ctx.globalAlpha = 1
    ctx.filter = 'none'
}

const zoomOut: TransitionDraw = ({ ctx, w, h, A, B, m }) => {
    clear(ctx, w, h)
    ctx.globalAlpha = 1 - m
    A(ctx, { scale: 1 - 0.2 * m })
    ctx.globalAlpha = m
    B(ctx, { scale: 1.25 - 0.25 * m })
    ctx.globalAlpha = 1
}

const spin: TransitionDraw = ({ ctx, w, h, A, B, m }) => {
    const filter = supportsFilter(ctx)
    clear(ctx, w, h)
    if (filter) ctx.filter = `blur(${(bell(m) * 4).toFixed(2)}px)`
    ctx.globalAlpha = 1 - m
    A(ctx, { scale: 1 + 0.45 * m, rotate: 0.35 * m })
    ctx.globalAlpha = m
    B(ctx, { scale: 1.45 - 0.45 * m, rotate: -0.35 * (1 - m) })
    ctx.globalAlpha = 1
    ctx.filter = 'none'
}

const lightDissolve: TransitionDraw = ({ ctx, w, h, A, B, m }) => {
    // 더하기 합성: 가운데에서 살짝 밝아지며 넘어간다
    clear(ctx, w, h)
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 1 - m
    A(ctx)
    ctx.globalAlpha = m
    B(ctx)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
}

const chromaDissolve: TransitionDraw = args => {
    dissolve(args)
    const offset = Math.round(bell(args.m) * args.w * 0.012)
    if (offset >= 1) rgbSplit(args.ctx, args.kit, snapshot(args.ctx, args.kit, args.w, args.h), args.w, args.h, offset)
}

const flash: TransitionDraw = ({ ctx, w, h, A, B, raw }) => {
    const m = smootherstep(clamp01((raw - 0.35) / 0.3)) // 하얗게 번쩍하는 순간에 바뀐다
    A(ctx)
    ctx.globalAlpha = m
    B(ctx)
    ctx.globalAlpha = Math.exp(-(((raw - 0.5) / 0.12) ** 2)) * 0.8
    ctx.globalCompositeOperation = 'lighter'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
}

const lightLeak: TransitionDraw = args => {
    dissolve(args)
    const { ctx, w, h, raw } = args
    const strength = bell(raw)
    const cx = (-0.2 + 1.4 * raw) * w
    for (const [ox, oy, r, color] of [[0, 0.3, 0.75, '255,150,60'], [-0.25, 0.75, 0.55, '255,90,120']] as const) {
        const gradient = ctx.createRadialGradient(cx + ox * w, oy * h, 0, cx + ox * w, oy * h, r * Math.max(w, h))
        gradient.addColorStop(0, `rgba(${color},${0.75 * strength})`)
        gradient.addColorStop(1, `rgba(${color},0)`)
        ctx.globalCompositeOperation = 'screen'
        ctx.fillStyle = gradient
        ctx.fillRect(0, 0, w, h)
    }
    ctx.globalCompositeOperation = 'source-over'
}

const filmBurn: TransitionDraw = ({ ctx, w, h, A, B, raw, m }) => {
    const filter = supportsFilter(ctx)
    const burn = bell(raw) ** 2
    if (filter) ctx.filter = `brightness(${(1 + burn * 0.7).toFixed(3)}) saturate(${(1 + burn * 0.4).toFixed(3)})`
    A(ctx)
    ctx.globalAlpha = m
    B(ctx)
    ctx.globalAlpha = 1
    ctx.filter = 'none'
    // 가장자리부터 타들어오는 주황빛
    const gradient = ctx.createRadialGradient(w * 0.85, h * 0.2, 0, w * 0.85, h * 0.2, Math.max(w, h))
    gradient.addColorStop(0, `rgba(255,190,110,${0.6 * burn})`)
    gradient.addColorStop(0.5, `rgba(255,90,20,${0.3 * burn})`)
    gradient.addColorStop(1, 'rgba(120,20,0,0)')
    ctx.globalCompositeOperation = 'screen'
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, w, h)
    ctx.globalCompositeOperation = 'source-over'
}

const pixelDissolve: TransitionDraw = ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const fw = Math.max(4, Math.round(w / 14))
    const fh = Math.max(4, Math.round(h / 14))
    const field = noiseField(kit, 'cells', fw, fh)
    const mask = fieldMask(kit, fw, fh, i => (m >= 1 || field[i] < m ? 1 : 0), false)
    maskedOver(ctx, kit, w, h, B, target => mask(target, w, h))
}

const mosaic: TransitionDraw = ({ ctx, kit, w, h, A, B, raw }) => {
    // A가 점점 굵은 모자이크가 됐다가 B의 모자이크가 점점 풀린다
    const block = 1 + Math.round(bell(raw) ** 1.5 * Math.max(w, h) / 22)
    const sw = Math.max(1, Math.round(w / block))
    const sh = Math.max(1, Math.round(h / block))
    const small = kit.small
    small.width = sw
    small.height = sh
    const sctx = ctx2d(small)
    sctx.save()
    sctx.scale(sw / w, sh / h)
    sctx.fillStyle = '#000'
    sctx.fillRect(0, 0, w, h)
    const m = smootherstep(clamp01((raw - 0.4) / 0.2))
    A(sctx)
    sctx.globalAlpha = m
    B(sctx)
    sctx.restore()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(small, 0, 0, w, h)
    ctx.imageSmoothingEnabled = true
}

const glitch: TransitionDraw = ({ ctx, kit, w, h, A, B, raw }) => {
    const intensity = bell(raw)
    const step = Math.floor(raw * 14)
    ;(raw < 0.5 ? A : B)(ctx)
    if (intensity < 0.05) return
    const src = snapshot(ctx, kit, w, h)
    // 가로 띠를 몇 줄 엇갈리게 민다
    const slices = 7
    for (let i = 0; i < slices; i++) {
        if (hash(i, step, 3) > 0.55) continue
        const y = Math.floor(hash(i, step, 5) * h)
        const sliceH = Math.max(2, Math.floor(hash(i, step, 9) * h * 0.12))
        const shift = (hash(i, step, 13) - 0.5) * w * 0.16 * intensity
        ctx.drawImage(src, 0, y, w, sliceH, shift, y, w, sliceH)
    }
    const split = Math.round(intensity * w * 0.014)
    if (split >= 1) rgbSplit(ctx, kit, snapshot(ctx, kit, w, h), w, h, split)
}

const fieldDissolve = (kind: 'cloud' | 'ink'): TransitionDraw => ({ ctx, kit, w, h, A, B, m }) => {
    A(ctx)
    const fw = 72
    const fh = Math.max(8, Math.round((72 * h) / w))
    const field = noiseField(kit, kind, fw, fh)
    const soft = kind === 'cloud' ? 0.22 : 0.12
    const edge = m * (1 + soft)
    const mask = fieldMask(kit, fw, fh, i => (edge - field[i]) / soft, true)
    maskedOver(ctx, kit, w, h, B, target => mask(target, w, h))
}

const lumaDissolve: TransitionDraw = ({ ctx, kit, w, h, A, B, m }) => {
    // B의 밝은 곳부터 먼저 드러난다
    A(ctx)
    const fw = Math.max(8, Math.round(w / 6))
    const fh = Math.max(8, Math.round(h / 6))
    const small = kit.small
    small.width = fw
    small.height = fh
    const sctx = ctx2d(small)
    sctx.save()
    sctx.scale(fw / w, fh / h)
    sctx.fillStyle = '#000'
    sctx.fillRect(0, 0, w, h)
    B(sctx)
    sctx.restore()
    const pixels = sctx.getImageData(0, 0, fw, fh).data
    const soft = 0.3
    const threshold = 1 - m * (1 + soft)
    const mask = fieldMask(kit, fw, fh, i => {
        const luma = (0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2]) / 255
        return (luma - threshold) / soft
    }, true)
    maskedOver(ctx, kit, w, h, B, target => mask(target, w, h))
}

const zoomDissolve: TransitionDraw = ({ ctx, A, B, m }) => {
    A(ctx, { scale: 1 + 0.06 * m })
    ctx.globalAlpha = m
    B(ctx, { scale: 1.06 - 0.06 * m })
    ctx.globalAlpha = 1
}

const blurDissolve: TransitionDraw = args => {
    const { ctx, A, B, m } = args
    if (!supportsFilter(ctx)) return dissolve(args)
    ctx.filter = `blur(${(m * 10).toFixed(2)}px)`
    A(ctx)
    ctx.filter = `blur(${((1 - m) * 10).toFixed(2)}px)`
    ctx.globalAlpha = m
    B(ctx)
    ctx.globalAlpha = 1
    ctx.filter = 'none'
}

export const COVER_TRANSITION_DRAW: Record<CoverTransition, TransitionDraw> = {
    cut: ({ ctx, A, B, m }) => (m < 0.5 ? A : B)(ctx),
    dissolve,
    fadeBlack: fadeThrough('#000'),
    fadeWhite: fadeThrough('#fff'),
    zoomDissolve,
    blurDissolve,
    lightDissolve,
    chromaDissolve,
    softWipe: wipe(1, 0.25),
    wipeLeft: wipe(-1, 0.25),
    wipeDown: wipe(0.15, 1),
    wipeUp: wipe(-0.15, -1),
    wipeDiagonal: wipe(1, 1),
    clockWipe,
    irisOpen: shapeOpen('circle'),
    irisClose,
    heartOpen: shapeOpen('heart'),
    diamondOpen: shapeOpen('diamond'),
    doorHorizontal: door(true),
    doorVertical: door(false),
    blindsHorizontal: blinds(true),
    blindsVertical: blinds(false),
    checker,
    pushLeft: push(-1, 0),
    pushRight: push(1, 0),
    pushUp: push(0, -1),
    pushDown: push(0, 1),
    coverLeft,
    revealLeft,
    whipPan,
    zoomThrough,
    zoomOut,
    spin,
    flash,
    lightLeak,
    filmBurn,
    pixelDissolve,
    mosaic,
    glitch,
    inkSpread: fieldDissolve('ink'),
    cloudDissolve: fieldDissolve('cloud'),
    lumaDissolve,
}

// ─── 한 프레임 ─────────────────────────────────────────────────────────────

function slideTransform(options: CoverDrawOptions, p: number, spanMs: number): MotionTransform {
    const motion = motionTransform(options.motion, p)
    if (!options.live) return motion
    const strength = options.liveStrength
    return combineMotion(combineMotion(motion, liveShake(p, spanMs, strength)), { scale: liveOverscan(strength), dx: 0, dy: 0, rotate: 0 })
}

/** 한 프레임을 그린다 */
export function drawCoverFrame(ctx: Ctx, kit: CoverDrawKit, images: readonly Source[], frame: CoverFrame, options: CoverDrawOptions) {
    const { width: w, height: h } = options
    resizeCoverKit(kit, w, h)
    clear(ctx, w, h)
    ctx.save()

    const A = slideDrawer(images[frame.a], slideTransform(options, frame.pa, frame.spanA), options)
    if (frame.b === null) {
        A(ctx)
    } else {
        const B = slideDrawer(images[frame.b], slideTransform(options, frame.pb, frame.spanB), options)
        const draw = COVER_TRANSITION_DRAW[options.transition] || dissolve
        draw({ ctx, kit, w, h, A, B, m: smootherstep(frame.mix), raw: clamp01(frame.mix) })
    }
    ctx.restore()
    ctx.save()
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.filter = 'none'

    if (options.glow && supportsFilter(ctx)) {
        // 흐리게 만든 사본을 '스크린'으로 살짝 얹어 은은하게 빛나게
        const layer = ctx2d(kit.layer)
        layer.save()
        layer.globalCompositeOperation = 'copy'
        layer.filter = `blur(${Math.round(Math.max(w, h) / 70)}px)`
        layer.drawImage(ctx.canvas, 0, 0)
        layer.restore()
        ctx.globalCompositeOperation = 'screen'
        ctx.globalAlpha = 0.28
        ctx.drawImage(kit.layer, 0, 0)
        ctx.globalCompositeOperation = 'source-over'
        ctx.globalAlpha = 1
    }

    if (options.shine) {
        const position = shinePosition(frame.hold)
        if (position !== null) {
            const cx = position * w
            const band = w * 0.22
            const gradient = ctx.createLinearGradient(cx - band, -h * 0.1, cx + band, h * 0.1)
            gradient.addColorStop(0, 'rgba(255,255,255,0)')
            gradient.addColorStop(0.5, 'rgba(255,255,255,0.32)')
            gradient.addColorStop(1, 'rgba(255,255,255,0)')
            ctx.globalCompositeOperation = 'screen'
            ctx.fillStyle = gradient
            ctx.fillRect(0, 0, w, h)
            ctx.globalCompositeOperation = 'source-over'
        }
    }

    if (options.vignette) {
        const radius = Math.hypot(w, h) / 2
        const gradient = ctx.createRadialGradient(w / 2, h / 2, radius * 0.45, w / 2, h / 2, radius)
        gradient.addColorStop(0, 'rgba(0,0,0,0)')
        gradient.addColorStop(1, 'rgba(0,0,0,0.5)')
        ctx.fillStyle = gradient
        ctx.fillRect(0, 0, w, h)
    }
    ctx.restore()
}
