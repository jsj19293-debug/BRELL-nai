// WebP 표지 시간표 · 움직임 · 압축 단계 점검: node --experimental-strip-types scripts/check-webp-cover.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
    COVER_MIN_FRAME_MS, COVER_SIZE_PRESETS, COVER_TRANSITIONS, COVER_TRANSITION_GROUPS, combineMotion, coverCandidates, liveOverscan,
    liveShake, motionTransform, nextCompressStep, planCoverTimeline, scaledSize, shinePosition, smootherstep, smoothstep,
} from '../src/lib/webp-cover.ts'

const sum = frames => frames.reduce((total, frame) => total + frame.durationMs, 0)
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`)

// 이징
assert.equal(smoothstep(0), 0); assert.equal(smoothstep(1), 1); close(smoothstep(0.5), 0.5)
assert.equal(smootherstep(-1), 0); assert.equal(smootherstep(2), 1); close(smootherstep(0.5), 0.5)

// 크기 프리셋: 바베 2:3, 에덴 3:4
for (const preset of COVER_SIZE_PRESETS) {
    const ratio = preset.width / preset.height
    if (preset.id.startsWith('babe')) close(ratio, 2 / 3, 1e-6)
    if (preset.id.startsWith('eden')) close(ratio, 3 / 4, 1e-6)
    assert.equal(preset.width % 2, 0); assert.equal(preset.height % 2, 0)
}

// 컷 · 정지: 장면마다 1프레임, 길이 그대로
let frames = planCoverTimeline({ holdMs: [1500, 2000, 1000], transition: 'cut', transitionMs: 600, fps: 15, loop: true, animatedHold: false })
assert.equal(frames.length, 3)
assert.deepEqual(frames.map(f => f.durationMs), [1500, 2000, 1000])
assert.ok(frames.every(f => f.b === null))

// 디졸브 · 정지 · 반복 없음: 정지 3 + 전환 2구간(각 9프레임)
frames = planCoverTimeline({ holdMs: [1500, 1500, 1500], transition: 'dissolve', transitionMs: 600, fps: 15, loop: false, animatedHold: false })
assert.equal(frames.length, 3 + 9 * 2)
assert.equal(sum(frames), 1500 * 3 + 600 * 2)
const trans = frames.filter(f => f.b !== null)
assert.ok(trans.every((f, i, list) => i === 0 || list[i - 1].a !== f.a || list[i - 1].mix < f.mix), '전환 진행도는 늘기만 한다')
assert.ok(frames.every(f => f.durationMs >= COVER_MIN_FRAME_MS))

// 반복: 마지막 → 첫 장면 전환이 붙는다
frames = planCoverTimeline({ holdMs: [1000, 1000], transition: 'dissolve', transitionMs: 500, fps: 12, loop: true, animatedHold: true })
assert.equal(sum(frames), 1000 * 2 + 500 * 2)
const last = frames[frames.length - 1]
assert.equal(last.a, 1); assert.equal(last.b, 0)
// 첫 장면의 움직임이 끝 전환 → 처음으로 끊기지 않고 이어진다
const first = frames[0]
assert.equal(first.a, 0); assert.equal(first.b, null)
assert.ok(last.pb < first.pa && first.pa - last.pb < 0.1, `${last.pb} → ${first.pa}`)
// 각 장면의 움직임 진행도는 장면 안에서 늘기만 한다
for (const index of [0, 1]) {
    const seq = frames.filter(f => f.a === index && f.b === null).map(f => f.pa)
    assert.ok(seq.every((p, i) => i === 0 || seq[i - 1] < p))
}

// 장면 1개면 전환 없음
frames = planCoverTimeline({ holdMs: [2000], transition: 'dissolve', transitionMs: 600, fps: 15, loop: true, animatedHold: true })
assert.ok(frames.every(f => f.b === null)); assert.equal(sum(frames), 2000)
assert.deepEqual(planCoverTimeline({ holdMs: [], transition: 'dissolve', transitionMs: 600, fps: 15, loop: true, animatedHold: false }), [])

// 길이 오차가 쌓이지 않는다 (fps 7 → 1000/7ms 프레임)
frames = planCoverTimeline({ holdMs: [1300, 1700, 900, 2100], transition: 'zoomDissolve', transitionMs: 700, fps: 7, loop: true, animatedHold: true })
assert.equal(sum(frames), 1300 + 1700 + 900 + 2100 + 700 * 4)

// 움직임
assert.deepEqual(motionTransform('none', 0.3), { scale: 1, dx: 0, dy: 0, rotate: 0 })
close(motionTransform('zoomIn', 0).scale, 1); close(motionTransform('zoomIn', 1).scale, 1.08)
close(motionTransform('zoomOut', 0).scale, 1.08); close(motionTransform('zoomOut', 1).scale, 1)
close(motionTransform('panLeft', 0).dx, 0.035); close(motionTransform('panLeft', 1).dx, -0.035)
close(motionTransform('panRight', 0).dx, -0.035)
close(motionTransform('breathe', 0).scale, 1); close(motionTransform('breathe', 1).scale, 1, 1e-12); close(motionTransform('breathe', 0.5).scale, 1.03)
// 팬은 확대된 상태라 가장자리가 비지 않는다: 확대 여유(4%) > 이동량(3.5%)
assert.ok((motionTransform('panLeft', 0).scale - 1) / 2 > 0.035)

// 샤인
assert.equal(shinePosition(null), null); assert.equal(shinePosition(0.1), null); assert.equal(shinePosition(0.9), null)
assert.ok(shinePosition(0.2) < 0 && shinePosition(0.8) > 1)

// 압축 단계: 화질 → fps → 크기
let step = { quality: 90, fps: 15, scale: 1 }
const seen = []
while (step) { seen.push(step); step = nextCompressStep(step, true) }
assert.deepEqual(seen.slice(0, 7).map(s => s.quality), [90, 80, 70, 60, 50, 40, 40])
assert.equal(seen[6].fps, 10); assert.equal(seen[7].fps, 8)
assert.ok(seen.at(-1).scale <= 0.5 && seen.at(-1).scale > 0.4)
assert.equal(nextCompressStep({ quality: 40, fps: 15, scale: 1 }, false).scale, 0.85)

assert.deepEqual(scaledSize(768, 1024, 0.85), { width: 652, height: 870 })
assert.deepEqual(coverCandidates([
    { id: 'old', timestamp: 1, isFavorite: false },
    { id: 'fav', timestamp: 2, isFavorite: true },
    { id: 'new', timestamp: 3, isFavorite: false },
]).map(image => image.id), ['fav', 'new', 'old'])

// 전환: 30종 이상, id 중복 없음, 모든 묶음에 하나 이상, 그리는 함수가 다 있다
assert.ok(COVER_TRANSITIONS.length >= 36, `전환 ${COVER_TRANSITIONS.length}종`)
assert.equal(new Set(COVER_TRANSITIONS.map(item => item.id)).size, COVER_TRANSITIONS.length)
for (const group of COVER_TRANSITION_GROUPS) assert.ok(COVER_TRANSITIONS.some(item => item.group === group), group)
const drawSource = readFileSync(new URL('../src/lib/webp-cover-draw.ts', import.meta.url), 'utf8')
const table = drawSource.slice(drawSource.indexOf('COVER_TRANSITION_DRAW'))
for (const { id } of COVER_TRANSITIONS) assert.match(table, new RegExp(`\\n    ${id}[,:]`), `그리는 함수 없음: ${id}`)

// 전환 시간표에 장면이 떠 있는 시간이 실린다
frames = planCoverTimeline({ holdMs: [2000, 2000], transition: 'dissolve', transitionMs: 800, fps: 15, loop: true, animatedHold: true })
assert.ok(frames.every(f => f.spanA === 3600 && (f.b === null ? f.spanB === 0 : f.spanB === 3600)))

// 라이브 흔들림: 아주 살짝 (이동 ±0.6% · 회전 ±0.35° 안), 한 바퀴 돌면 처음과 같다 (반복이 끊기지 않음)
let maxMove = 0
let maxRotate = 0
let maxScale = 0
for (let i = 0; i <= 600; i++) {
    const live = liveShake(i / 600, 9000)
    maxMove = Math.max(maxMove, Math.abs(live.dx), Math.abs(live.dy))
    maxRotate = Math.max(maxRotate, Math.abs(live.rotate))
    maxScale = Math.max(maxScale, Math.abs(live.scale - 1))
}
assert.ok(maxMove > 0.002 && maxMove < 0.006, `이동 ${maxMove}`)
assert.ok(maxRotate < (0.35 * Math.PI) / 180, `회전 ${maxRotate}`)
assert.ok(maxScale < 0.005)
for (const span of [1500, 3600, 9000, 20000]) {
    const start = liveShake(0, span)
    const end = liveShake(1, span)
    for (const key of ['scale', 'dx', 'dy', 'rotate']) close(start[key], end[key], 1e-12)
}
// 가장자리가 비지 않는다: 키운 여유(4.5%의 절반) > 최대 이동 + 회전으로 생기는 틈
assert.ok((liveOverscan(1) - 1) / 2 > maxMove + maxRotate * 0.75)
// 세기: 0.3 이면 폭도 0.3배, 키우는 여유도 같이 줄어든다
close(liveShake(0.37, 9000, 0.3).dx, liveShake(0.37, 9000, 1).dx * 0.3, 1e-15)
close(liveOverscan(0.3), 1.0135, 1e-12)
assert.ok((liveOverscan(0.3) - 1) / 2 > (maxMove + maxRotate * 0.75) * 0.3)
assert.equal(liveShake(0.37, 9000, 0).dx, 0)
assert.deepEqual(combineMotion({ scale: 2, dx: 0.1, dy: 0, rotate: 0.1 }, { scale: 1.5, dx: 0.2, dy: 0.3, rotate: 0.2 }), { scale: 3, dx: 0.30000000000000004, dy: 0.3, rotate: 0.30000000000000004 })

console.log('check-webp-cover: ok')
