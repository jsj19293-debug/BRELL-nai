// 태그 약화: 고정 칸(기본 프롬프트)은 그대로 두고 그 아래 칸들을 `0.75::…::`로 감싸 보낸다.
// Atelier 0.3.0(GPL-3.0)의 일반 태그 약화와 같은 규칙이다.

export const GENERAL_WEIGHT_DEFAULT = 0.75
export const GENERAL_WEIGHT_MIN = 0.3
export const GENERAL_WEIGHT_MAX = 1

export const parseGeneralWeight = (value: unknown) => {
    const n = Number(value)
    if (value == null || value === '' || !Number.isFinite(n)) return GENERAL_WEIGHT_DEFAULT
    return Math.min(GENERAL_WEIGHT_MAX, Math.max(GENERAL_WEIGHT_MIN, n))
}

const fmt = (n: number) => String(Number(n.toFixed(4)))
const hasContent = (text: string) => /[\p{L}\p{N}]/u.test(text)

const wrapRun = (run: string, weight: number) => {
    if (!hasContent(run)) return run
    const m = /^([\s,]*)([\s\S]*?)([\s,]*)$/.exec(run)!
    return `${m[1]}${fmt(weight)}::${m[2]}::${m[3]}`
}

/** 이미 `숫자::…::`로 감싼 구간은 그 숫자에 가중치를 곱하고, 나머지는 통째로 감싼다. */
export const weakenText = (text: string, weight: number) => {
    if (!hasContent(text)) return text
    const opens = [...text.matchAll(/(-?\d*\.?\d+)::/g)]
    if (opens.length === 0) return wrapRun(text, weight)
    let out = ''
    let pos = 0
    for (const m of opens) {
        const start = m.index
        if (start < pos) continue
        const innerStart = start + m[0].length
        const close = text.indexOf('::', innerStart)
        const end = close < 0 ? text.length : close + 2
        const inner = text.slice(innerStart, close < 0 ? text.length : close)
        out += wrapRun(text.slice(pos, start), weight)
        const n = Number(m[1])
        // 0 이하(빼기 가중치)는 건드리지 않는다.
        out += n > 0 ? `${fmt(n * weight)}::${inner}::` : text.slice(start, end)
        pos = end
    }
    out += wrapRun(text.slice(pos), weight)
    return out
}

/** 고정 칸은 그대로, 나머지 칸은 이어 붙여 한 번에 약하게 감싼다. */
export const composeWeakened = (fixed: string, rest: string[], weight: number) => {
    const tail = rest.filter(part => part.trim()).join(', ')
    const weakened = tail ? weakenText(tail, weight) : ''
    return [fixed, weakened].filter(part => part.trim()).join(', ')
}
