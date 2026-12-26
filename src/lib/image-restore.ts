/**
 * 이미지에서 복원: 저장 폴더에 남은 이미지의 메타데이터(nais2-params, NovelAI Comment)와
 * 폴더 구조로 작품 · 씬 · 씬 프롬프트 · 캐릭터 프롬프트 · 기본 프롬프트를 다시 만든다.
 * 앱 데이터 폴더가 지워졌을 때 쓰는 마지막 수단이다. (저장소를 불러오지 않는 순수 함수만 둔다.)
 */

export interface RestoreFile { path: string; name: string; modifiedMs: number }
export interface RestoreMeta { fileName: string; modifiedMs: number; params: string | null; comment: string | null }
export interface RestoreScene { name: string; path: string; files: RestoreFile[]; meta: RestoreMeta | null }
export interface RestorePreset { folder: string; group: string | null; scenes: RestoreScene[] }
export interface RestoreScan {
    root: string
    sceneRoot: string | null
    presets: RestorePreset[]
    skipped: string[]
    main: RestoreMeta[]
    mainCount: number
}

export interface RestoreSummary {
    presets: number
    scenes: number
    images: number
    characters: number
    characterScenes: number
    basePrompt: boolean
    /** 프롬프트를 읽지 못했거나 확인이 필요한 씬 */
    unreadable: string[]
    skipped: string[]
}

export interface RestoreResult {
    backup: Record<string, unknown>
    summary: RestoreSummary
}

const RESERVATION_FOLDER = '예약대형'
const GRAND_FOLDER = '대형씬'
const RESERVATION_PREFIX = '[예약] '
const GRAND_PREFIX = '[대형] '

const QUALITY_SUFFIXES = [
    'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general',
    'very aesthetic, masterpiece, no text',
    'very aesthetic, amazing quality, no text',
    'best quality, amazing quality, very aesthetic, absurdres',
    'no text, best quality, very aesthetic, absurdres',
    'rating:general, best quality, very aesthetic, absurdres',
    '{best quality}, {amazing quality}',
]

interface ParsedMeta {
    params: Record<string, any> | null
    comment: Record<string, any> | null
    timestamp: number
}

function decodeBase64Json(value: string): Record<string, any> | null {
    try {
        const binary = atob(value.trim())
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
        return JSON.parse(new TextDecoder('utf-8').decode(bytes))
    } catch {
        try { return JSON.parse(value) } catch { return null }
    }
}

export function fileTimestamp(name: string, fallback: number): number {
    const match = name.match(/(\d{13})(?!\d)/)
    if (match) {
        const value = Number(match[1])
        if (value > 978_307_200_000 && value < 4_102_444_800_000) return value
    }
    return Math.round(fallback)
}

function parseMeta(meta: RestoreMeta | null): ParsedMeta | null {
    if (!meta) return null
    const params = meta.params ? decodeBase64Json(meta.params) : null
    let comment: Record<string, any> | null = null
    if (meta.comment) {
        try { comment = JSON.parse(meta.comment) } catch { comment = null }
    }
    if (!params && !comment) return null
    return { params, comment, timestamp: fileTimestamp(meta.fileName, meta.modifiedMs) }
}

/** 공백을 한 칸으로 줄인 글과, 줄인 글의 각 글자가 원문 어디였는지. */
function collapse(text: string): { out: string; map: number[] } {
    let out = ''
    const map: number[] = []
    let lastSpace = false
    for (let index = 0; index < text.length; index++) {
        const ch = text[index]
        if (/\s/.test(ch)) {
            if (lastSpace) continue
            out += ' '
            map.push(index)
            lastSpace = true
        } else {
            out += ch
            map.push(index)
            lastSpace = false
        }
    }
    map.push(text.length)
    return { out, map }
}

/**
 * 합쳐진 프롬프트(caption)에서 기본 프롬프트(base) 뒤에 붙은 부분을 돌려준다.
 * base의 태그를 순서대로 caption에서 찾아가며, 마지막으로 찾은 태그 뒤가 씬 부분이다.
 */
export function remainderAfter(caption: string, base: string): { rest: string; matched: number; total: number } {
    const tokens = base.split(',').map(token => token.replace(/\s+/g, ' ').trim()).filter(Boolean)
    const { out, map } = collapse(caption)
    let position = 0
    let matched = 0
    for (const token of tokens) {
        const found = out.indexOf(token, position)
        if (found < 0) continue
        position = found + token.length
        matched++
    }
    return { rest: caption.slice(map[Math.min(position, map.length - 1)]), matched, total: tokens.length }
}

export function stripQuality(text: string): string {
    let value = text.replace(/[\s,]+$/, '')
    for (const suffix of QUALITY_SUFFIXES) {
        if (value.endsWith(suffix)) {
            value = value.slice(0, value.length - suffix.length)
            break
        }
    }
    return value.replace(/^[\s,]+/, '').replace(/[\s,]+$/, '')
}

const naturalCompare = (left: string, right: string) => left.localeCompare(right, 'ko', { numeric: true, sensitivity: 'base' })

interface BuiltScene {
    scene: Record<string, any>
    readable: boolean
    weak: boolean
    negativeRest: string
    characterIds: string[]
    characterNames: string[]
    referenceIds: string[]
}

interface BuiltPreset {
    source: RestorePreset
    name: string
    scenes: BuiltScene[]
    createdAt: number
    newest: number
}

export function buildRestoreBackup(scan: RestoreScan, now = Date.now()): RestoreResult {
    let counter = 0
    const makeId = (prefix: string) => `${prefix}-restored-${now.toString(36)}-${(counter++).toString(36)}`

    // 캐릭터: 같은 id는 가장 최근 이미지의 내용이 이긴다. 순서는 처음 보인 순.
    const characters = new Map<string, { data: Record<string, any>; timestamp: number; firstSeen: number }>()
    const collectCharacters = (meta: ParsedMeta | null): Array<{ id: string; name: string }> => {
        const list = meta?.params?.generationSources?.characterPrompts
        if (!Array.isArray(list)) return []
        const seen: Array<{ id: string; name: string }> = []
        for (const item of list) {
            if (!item || typeof item.id !== 'string' || typeof item.prompt !== 'string') continue
            const data: Record<string, any> = {
                id: item.id,
                name: typeof item.name === 'string' ? item.name : '',
                prompt: item.prompt,
                negative: typeof item.negative === 'string' ? item.negative : '',
                enabled: false,
                promptEnabled: item.promptEnabled !== false,
                negativeEnabled: item.negativeEnabled !== false,
                costumeEnabled: item.costumeEnabled !== false,
                position: item.position && typeof item.position.x === 'number' ? item.position : { x: 0.5, y: 0.5 },
            }
            if (typeof item.presetId === 'string') data.presetId = item.presetId
            seen.push({ id: data.id, name: data.name })
            const known = characters.get(item.id)
            const timestamp = meta!.timestamp
            if (!known) characters.set(item.id, { data, timestamp, firstSeen: timestamp })
            else {
                known.firstSeen = Math.min(known.firstSeen, timestamp)
                if (timestamp >= known.timestamp) { known.data = data; known.timestamp = timestamp }
            }
        }
        return seen
    }

    const buildScene = (source: RestoreScene): BuiltScene => {
        const images = source.files.map(file => ({
            id: makeId('img'),
            url: file.path,
            timestamp: fileTimestamp(file.name, file.modifiedMs),
            isFavorite: false,
        })).sort((left, right) => right.timestamp - left.timestamp)
        const scene: Record<string, any> = {
            id: makeId('scene'),
            name: source.name,
            scenePrompt: '',
            sceneNegativePrompt: '',
            queueCount: 0,
            images,
            folderPath: source.path,
            createdAt: images.length > 0 ? images[images.length - 1].timestamp : now,
        }
        const meta = parseMeta(source.meta)
        if (!meta?.comment) return { scene, readable: false, weak: false, negativeRest: '', characterIds: [], characterNames: [], referenceIds: [] }
        const seen = collectCharacters(meta)
        const comment = meta.comment
        const parts = meta.params?.promptParts ?? {}
        const caption: string = comment.v4_prompt?.caption?.base_caption ?? comment.prompt ?? ''
        const base = [parts.base, parts.additional, parts.detail].filter((part: unknown) => typeof part === 'string' && part).join(', ')
        const positive = remainderAfter(caption, base)
        scene.scenePrompt = stripQuality(positive.rest)
        const negativeCaption: string = comment.v4_negative_prompt?.caption?.base_caption ?? comment.uc ?? ''
        const negative = remainderAfter(negativeCaption, typeof parts.negative === 'string' ? parts.negative : '')
        if (typeof comment.width === 'number') scene.width = comment.width
        if (typeof comment.height === 'number') scene.height = comment.height
        const references = meta.params?.generationSources?.characterReferences
        return {
            scene,
            readable: true,
            weak: !meta.params?.promptParts || (positive.total > 0 && positive.matched < positive.total * 0.6),
            negativeRest: negative.rest.replace(/^[\s,]+/, '').replace(/[\s,]+$/, ''),
            characterIds: seen.map(item => item.id),
            characterNames: seen.map(item => item.name),
            referenceIds: Array.isArray(references) ? references.map((item: any) => item?.id).filter((id: unknown): id is string => typeof id === 'string') : [],
        }
    }

    const built: BuiltPreset[] = []
    for (const source of scan.presets) {
        const scenes = source.scenes.map(buildScene).sort((left, right) => naturalCompare(left.scene.name, right.scene.name))
        if (scenes.length === 0) continue
        const times = scenes.flatMap(item => item.scene.images.map((image: any) => image.timestamp as number))
        built.push({
            source,
            name: source.group ? `${source.folder} - ${source.group}` : source.folder,
            scenes,
            createdAt: times.length > 0 ? Math.min(...times) : now,
            newest: times.length > 0 ? Math.max(...times) : 0,
        })
    }

    // 씬 네거티브: 절반 넘는 씬에서 똑같이 나오는 꼬리는 씬 것이 아니라 공통 설정이므로 뺀다.
    const negativeCounts = new Map<string, number>()
    let readableScenes = 0
    for (const preset of built) for (const item of preset.scenes) {
        if (!item.readable) continue
        readableScenes++
        negativeCounts.set(item.negativeRest, (negativeCounts.get(item.negativeRest) ?? 0) + 1)
    }
    const commonNegatives = new Set<string>()
    for (const [value, count] of negativeCounts) {
        if (value && readableScenes > 5 && count >= readableScenes * 0.5) commonNegatives.add(value)
    }

    const unreadable: string[] = []
    const presets: Array<Record<string, any>> = []
    const builtById = new Map<string, BuiltPreset>()
    for (const preset of built) {
        const scenes = preset.scenes.map(item => {
            if (item.readable && item.negativeRest && !commonNegatives.has(item.negativeRest)) item.scene.sceneNegativePrompt = item.negativeRest
            if (!item.readable) unreadable.push(`${preset.name} / ${item.scene.name}`)
            else if (item.weak) unreadable.push(`${preset.name} / ${item.scene.name} (씬 프롬프트 확인 필요)`)
            return item.scene
        })
        const id = makeId('preset')
        presets.push({ id, name: preset.name, scenes, createdAt: preset.createdAt })
        builtById.set(id, preset)
    }
    presets.sort((left, right) => left.createdAt - right.createdAt)

    // ── 캐릭터씬 다시 잇기
    // 작품의 모든 씬이 같은 캐릭터 하나로만 뽑혔고, 원본으로 볼 작품이 있으면 그 캐릭터의 캐릭터씬으로 잇는다.
    //  - 예약대형/<캐릭터>, 대형씬/<캐릭터>: 씬 이름이 가장 많이 겹치는 작품이 원본
    //  - "<캐릭터> - <작품>": 뒤쪽 이름의 작품이 원본
    // "(복사본 N)"은 직접 복사한 작품이므로 그대로 둔다.
    const singleCharacter = (preset: BuiltPreset): { id: string; name: string } | null => {
        let found: { id: string; name: string } | null = null
        let readable = 0
        for (const item of preset.scenes) {
            if (!item.readable) continue
            readable++
            if (item.characterIds.length !== 1) return null
            if (!found) found = { id: item.characterIds[0], name: item.characterNames[0] }
            else if (found.id !== item.characterIds[0]) return null
        }
        return readable > 0 ? found : null
    }
    const isGrouped = (preset: BuiltPreset) => !!preset.source.group
    const originals = presets.filter(preset => {
        const source = builtById.get(preset.id)!
        return !isGrouped(source)
    })
    const sceneNames = (preset: Record<string, any>) => new Set<string>(preset.scenes.map((scene: any) => String(scene.name).toLocaleLowerCase()))
    const bestOverlap = (preset: Record<string, any>): Record<string, any> | null => {
        const names = sceneNames(preset)
        let best: Record<string, any> | null = null
        let bestScore = 0
        for (const candidate of originals) {
            if (candidate.id === preset.id) continue
            const other = sceneNames(candidate)
            let score = 0
            for (const name of names) if (other.has(name)) score++
            if (score > bestScore) { best = candidate; bestScore = score }
        }
        return best && bestScore >= Math.max(1, names.size * 0.5) ? best : null
    }
    let characterScenes = 0
    for (const preset of presets) {
        const source = builtById.get(preset.id)!
        const character = singleCharacter(source)
        if (!character) continue
        let parent: Record<string, any> | null = null
        const grouped = isGrouped(source)
        if (grouped) parent = bestOverlap(preset)
        else {
            const split = preset.name.indexOf(' - ')
            if (split > 0) {
                const parentName = preset.name.slice(split + 3)
                parent = originals.find(candidate => candidate.id !== preset.id && candidate.name === parentName) ?? null
            }
        }
        if (!parent) continue
        const referenceIds = [...new Set(source.scenes.flatMap(item => item.referenceIds))]
        const asset: Record<string, any> = {
            parentPresetId: parent.id,
            characterPromptId: character.id,
            characterName: character.name || source.source.group || preset.name,
            referenceIds,
        }
        if (grouped) {
            asset.reservation = true
            if (source.source.folder === GRAND_FOLDER) asset.grand = true
            const prefix = source.source.folder === GRAND_FOLDER ? GRAND_PREFIX : source.source.folder === RESERVATION_FOLDER ? RESERVATION_PREFIX : ''
            preset.name = `${prefix}${asset.characterName} - ${parent.name}`
        }
        preset.characterAsset = asset
        const parentScenes = new Map<string, string>(parent.scenes.map((scene: any) => [String(scene.name).toLocaleLowerCase(), scene.id as string]))
        for (const scene of preset.scenes) {
            const sourceSceneId = parentScenes.get(String(scene.name).toLocaleLowerCase())
            if (sourceSceneId) scene.sourceSceneId = sourceSceneId
        }
        characterScenes++
    }

    // ── 메인 모드 이미지: 캐릭터 프롬프트와 가장 최근 기본 프롬프트
    let latestMain: ParsedMeta | null = null
    for (const meta of scan.main) {
        const parsed = parseMeta(meta)
        if (!parsed) continue
        collectCharacters(parsed)
        if (parsed.params?.promptParts && (!latestMain || parsed.timestamp > latestMain.timestamp || (!latestMain.comment && parsed.comment))) {
            if (!latestMain || parsed.comment || !latestMain.comment) latestMain = parsed
        }
    }
    if (!latestMain) {
        // 메인 이미지가 없으면 가장 최근 씬 이미지의 기본 프롬프트를 쓴다.
        let newest: { meta: ParsedMeta; time: number } | null = null
        for (const source of scan.presets) for (const scene of source.scenes) {
            const parsed = parseMeta(scene.meta)
            if (parsed?.params?.promptParts && (!newest || parsed.timestamp > newest.time)) newest = { meta: parsed, time: parsed.timestamp }
        }
        latestMain = newest?.meta ?? null
    }

    const characterList = [...characters.values()].sort((left, right) => left.firstSeen - right.firstSeen).map(item => item.data)

    const backup: Record<string, unknown> = { _exportedAt: new Date(now).toISOString(), _version: '2.3', _restoredFromImages: true }
    let activePresetId = 'scene-default'
    let newestTime = -1
    for (const preset of presets) {
        const time = builtById.get(preset.id)!.newest
        if (time > newestTime) { newestTime = time; activePresetId = preset.id }
    }
    backup['nais2-forge-scenes'] = { state: { presets, activePresetId }, version: 0 }
    backup['nais2-forge-character-prompts'] = { state: { characters: characterList }, version: 1 }
    const parts = latestMain?.params?.promptParts
    if (parts) {
        const comment = latestMain!.comment ?? {}
        const state: Record<string, unknown> = {
            basePrompt: typeof parts.base === 'string' ? parts.base : '',
            additionalPrompt: typeof parts.additional === 'string' ? parts.additional : '',
            detailPrompt: typeof parts.detail === 'string' ? parts.detail : '',
            negativePrompt: typeof parts.negative === 'string' ? parts.negative : '',
        }
        if (typeof latestMain!.params!.qualityToggle === 'boolean') state.qualityToggle = latestMain!.params!.qualityToggle
        if (typeof latestMain!.params!.ucPreset === 'number') state.ucPreset = latestMain!.params!.ucPreset
        if (typeof comment.steps === 'number') state.steps = comment.steps
        if (typeof comment.scale === 'number') state.cfgScale = comment.scale
        if (typeof comment.cfg_rescale === 'number') state.cfgRescale = comment.cfg_rescale
        if (typeof comment.sampler === 'string') state.sampler = comment.sampler
        backup['nais2-forge-generation'] = { state, version: 0 }
    }

    return {
        backup,
        summary: {
            presets: presets.length,
            scenes: presets.reduce((sum, preset) => sum + preset.scenes.length, 0),
            images: presets.reduce((sum, preset) => sum + preset.scenes.reduce((inner: number, scene: any) => inner + scene.images.length, 0), 0),
            characters: characterList.length,
            characterScenes,
            basePrompt: !!parts,
            unreadable,
            skipped: scan.skipped,
        },
    }
}
