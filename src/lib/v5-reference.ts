// V5(nai-diffusion-5-*)는 요청 형식과 캐릭터 레퍼런스 규격이 V4.5와 다르다.
// 값은 Atelier 0.3.0(GPL-3.0, NAIS3 Custom 포크)이 novelai.net 웹 요청에 맞춰 둔 것을 따른다.

export const isV5Model = (model: string) => model.includes('nai-diffusion-5-')

/** V5는 바이브 트랜스퍼를 받지 않는다. */
export const supportsVibeTransfer = (model: string) => !isV5Model(model)

/** 레퍼런스 강도 상한: V5는 5, 그 밖은 1. */
export const referenceStrengthMax = (model: string) => isV5Model(model) ? 5 : 1

export const clampReferenceStrength = (strength: number, model: string) =>
    Math.min(Math.max(Number.isFinite(strength) ? strength : 0, 0), referenceStrengthMax(model))

const MEGAPIXEL = 1024 * 1024

/** V5 레퍼런스가 받는 크기 목록: 약 1메가픽셀, 가로·세로 모두 64의 배수. */
export const V5_REFERENCE_BUCKETS: readonly (readonly [number, number])[] = (() => {
    const portrait: [number, number][] = []
    for (let height = 4096; height >= 1024; height -= 64) {
        portrait.push([Math.floor(MEGAPIXEL / height / 64) * 64, height])
    }
    const landscape = portrait.slice(0, -1).reverse().map(([width, height]) => [height, width] as [number, number])
    return [...portrait, ...landscape]
})()

export interface ReferenceBucket {
    width: number
    height: number
    resizeWidth: number
    resizeHeight: number
    left: number
    top: number
}

/** 원본 비율에 가장 가까운 크기를 고르고, 덮도록 늘린 뒤 가운데를 잘라 낼 좌표를 돌려준다. */
export const pickV5ReferenceBucket = (width: number, height: number): ReferenceBucket => {
    const aspect = Math.log(Math.max(width, 1) / Math.max(height, 1))
    let best = V5_REFERENCE_BUCKETS[0]
    let bestDistance = Math.abs(aspect - Math.log(best[0] / best[1]))
    for (const bucket of V5_REFERENCE_BUCKETS) {
        const distance = Math.abs(aspect - Math.log(bucket[0] / bucket[1]))
        if (distance < bestDistance) {
            best = bucket
            bestDistance = distance
        }
    }
    const [bucketWidth, bucketHeight] = best
    const scale = Math.max(bucketWidth / Math.max(width, 1), bucketHeight / Math.max(height, 1))
    const resizeWidth = Math.max(Math.floor(width * scale + 0.5), bucketWidth)
    const resizeHeight = Math.max(Math.floor(height * scale + 0.5), bucketHeight)
    return {
        width: bucketWidth,
        height: bucketHeight,
        resizeWidth,
        resizeHeight,
        left: Math.floor((resizeWidth - bucketWidth) / 2),
        top: Math.floor((resizeHeight - bucketHeight) / 2),
    }
}

/** 모델이 받지 않는 값은 요청에서 뺀다: V5는 params_version 4, noise_schedule 없음. */
export const applyModelRequestRules = (parameters: Record<string, unknown>, model: string) => {
    if (!isV5Model(model)) return
    parameters.params_version = 4
    delete parameters.noise_schedule
}
