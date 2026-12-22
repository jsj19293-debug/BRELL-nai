/**
 * 대형 씬모드: 고른 씬을 고른 캐릭터 순서대로(1번 캐릭 → 2번 캐릭 → …) 한 명씩 뽑는다.
 * 캐릭터마다 "[대형] 캐릭터 - 작품" 프리셋을 하나 두고, 고른 씬을 그 안에 복제해 예약한다.
 * 생성은 예약대형과 같은 실행기(scene-reservation-runner)가 프리셋 순서대로 돌린다.
 *
 * 저장 위치 (씬이 원래 저장되는 폴더 아래):
 *   대형씬/<캐릭터>/<씬 이름>/
 * 레퍼런스를 켠 캐릭터는 고른 레퍼런스를 넣어 뽑고, i2i는 따로 돌리지 않는다.
 */
import type { AssetPreset, AssetScene } from './character-asset-presets.ts'
import { assetCharacterName } from './character-asset-presets.ts'

export const GRAND_ROOT_FOLDER = '대형씬'
export const GRAND_NAME_PREFIX = '[대형] '
export const GRAND_MAX_COUNT = 20

export interface GrandCharacter {
    id: string
    name: string
    /** 이 캐릭터에 넣을 레퍼런스 이미지 id. 비어 있으면 레퍼런스 없이 뽑는다. */
    referenceIds: string[]
}

export interface GrandRequest {
    /** 씬을 고른 작품 */
    presetId: string
    /** 뽑을 씬 (고른 순서대로) */
    sceneIds: readonly string[]
    /** 뽑을 캐릭터 (뽑는 순서대로) */
    characters: readonly GrandCharacter[]
    /** 씬 × 캐릭터마다 뽑을 장수 */
    count: number
    /** 씬이 저장되는 폴더(NAIS_Scene 또는 Nightmare_Scene)의 전체 경로 */
    sceneBasePath: string
}

export interface GrandPlan<Preset> {
    presets: Preset[]
    /** 실행 순서(캐릭터 순서)대로의 프리셋 id */
    presetIds: string[]
    images: number
}

const safeName = (name: string, fallback: string) =>
    name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().replace(/[. ]+$/, '') || fallback
const joinPath = (base: string, ...parts: string[]) =>
    [base.replace(/[\\/]+$/, ''), ...parts].join(base.includes('\\') ? '\\' : '/')
const lastSegment = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''

export function clampGrandCount(value: unknown): number {
    const number = Math.floor(Number(value))
    if (!Number.isFinite(number)) return 1
    return Math.min(GRAND_MAX_COUNT, Math.max(1, number))
}

/** 이 캐릭터 + 이 작품의 대형 씬모드 프리셋 */
export function findGrandPreset<Preset extends AssetPreset>(presets: readonly Preset[], characterId: string, sourcePresetId: string): Preset | undefined {
    return presets.find(preset =>
        preset.characterAsset?.grand
        && preset.characterAsset.characterPromptId === characterId
        && preset.characterAsset.parentPresetId === sourcePresetId)
}

type GrandScene = AssetScene & { sourceSceneId?: string }

/**
 * 계획을 세운다. 캐릭터 순서대로 프리셋이 만들어지고(이미 있으면 그 프리셋을 쓴다), 고른 씬만 장수만큼 예약된다.
 * 이미 뽑은 그림은 그대로 두고 더 뽑는다. 고르지 않은 씬의 예약은 0으로 돌린다.
 * 씬 내용(프롬프트 등)은 예약할 때마다 원본 작품의 지금 내용으로 다시 맞춘다.
 */
export function planGrandScenes<Scene extends GrandScene, Preset extends AssetPreset<Scene>>(
    presets: readonly Preset[],
    request: GrandRequest,
    makeId: (index: number) => string,
    now: number,
): GrandPlan<Preset> {
    const source = presets.find(preset => preset.id === request.presetId && !preset.characterAsset)
    if (!source) return { presets: [...presets], presetIds: [], images: 0 }
    const picked: Scene[] = []
    for (const sceneId of request.sceneIds) {
        const scene = source.scenes.find(item => item.id === sceneId)
        if (scene && !picked.includes(scene)) picked.push(scene)
    }
    const count = clampGrandCount(request.count)
    const next = [...presets]
    const takenNames = new Set(presets.map(preset => preset.name.toLocaleLowerCase()))
    const presetIds: string[] = []
    const seen = new Set<string>()
    let created = 0
    let images = 0
    if (picked.length === 0) return { presets: next, presetIds, images }

    request.characters.forEach((character, index) => {
        if (seen.has(character.id)) return
        seen.add(character.id)
        const characterName = assetCharacterName(character.name, index)
        const referenceIds = [...new Set(character.referenceIds)]
        const characterRoot = joinPath(request.sceneBasePath, GRAND_ROOT_FOLDER, safeName(characterName, '캐릭터'))
        const existingIndex = next.findIndex(preset =>
            preset.characterAsset?.grand
            && preset.characterAsset.characterPromptId === character.id
            && preset.characterAsset.parentPresetId === source.id)
        const existing = existingIndex >= 0 ? next[existingIndex] : null
        const presetId = existing?.id ?? makeId(created++)
        const takenFolders = new Set<string>()
        for (const scene of existing?.scenes ?? []) {
            if (scene.folderPath) takenFolders.add(lastSegment(scene.folderPath).toLocaleLowerCase())
        }
        const pickedIds = new Set(picked.map(scene => scene.id))
        // 전에 넣어 둔 씬: 이번에 고르지 않은 것은 예약만 0으로.
        const scenes: Scene[] = (existing?.scenes ?? []).map(scene =>
            scene.sourceSceneId && pickedIds.has(scene.sourceSceneId) ? scene : { ...scene, queueCount: 0 })
        let sceneSerial = scenes.length
        for (const original of picked) {
            const at = scenes.findIndex(scene => scene.sourceSceneId === original.id)
            const cloneSlots = original.multiCharacterSlots?.map(slot => ({
                ...slot,
                position: slot.position ? { ...slot.position } : undefined,
            }))
            if (at >= 0) {
                const mine = scenes[at]
                scenes[at] = {
                    ...original,
                    id: mine.id,
                    sourceSceneId: original.id,
                    images: mine.images,
                    folderPath: mine.folderPath,
                    queueCount: count,
                    multiCharacterSlots: cloneSlots,
                    createdAt: mine.createdAt,
                }
            } else {
                const base = safeName(original.name, `씬 ${sceneSerial + 1}`)
                let folderName = base
                for (let suffix = 2; takenFolders.has(folderName.toLocaleLowerCase()); suffix++) folderName = `${base} (${suffix})`
                takenFolders.add(folderName.toLocaleLowerCase())
                scenes.push({
                    ...original,
                    id: `${presetId}-scene-${now}-${sceneSerial++}`,
                    sourceSceneId: original.id,
                    images: [],
                    folderPath: joinPath(characterRoot, folderName),
                    queueCount: count,
                    multiCharacterSlots: cloneSlots,
                    createdAt: now,
                })
            }
            images += count
        }

        if (existing) {
            next[existingIndex] = {
                ...existing,
                scenes,
                characterAsset: { ...existing.characterAsset!, characterName, referenceIds },
            }
        } else {
            let name = `${GRAND_NAME_PREFIX}${characterName} - ${source.name}`
            for (let suffix = 2; takenNames.has(name.toLocaleLowerCase()); suffix++) name = `${GRAND_NAME_PREFIX}${characterName} - ${source.name} (${suffix})`
            takenNames.add(name.toLocaleLowerCase())
            next.push({
                ...source,
                id: presetId,
                name,
                createdAt: now,
                scenes,
                characterAsset: {
                    parentPresetId: source.id,
                    characterPromptId: character.id,
                    characterName,
                    referenceIds,
                    // 예약대형처럼 씬 모드 목록에는 보이지 않고, 정해 둔 폴더에 저장한다.
                    reservation: true,
                    grand: true,
                },
            } as Preset)
        }
        presetIds.push(presetId)
    })

    return { presets: next, presetIds, images }
}
