import { fileNamePrefix, sceneDirName } from '@/lib/storage-naming'
import { toast } from '@/components/ui/use-toast'
import { resolveSceneCharacterAddition, useSceneStore } from '@/stores/scene-store'
import { postprocessAfterSceneGeneration } from '@/services/postprocess-render'
import { useGenerationStore } from '@/stores/generation-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useSettingsStore } from '@/stores/settings-store'
import { useAuthStore } from '@/stores/auth-store'
import { generateImage, generateImageStream } from '@/services/novelai-api'
import { BaseDirectory, writeFile, mkdir, exists } from '@tauri-apps/plugin-fs'
import { pictureDir, join } from '@tauri-apps/api/path'
import { buildGenerationRequest } from '@/lib/generation-request'
import { imageBytesForSave } from '@/lib/save-image-bytes'
import { getModelCapabilities } from '@/lib/model-capabilities'
import { useCharacterStore } from '@/stores/character-store'
import { assetBehaviourEnabled, resolveCharacterAssetOverride } from '@/lib/character-asset-presets'
import { reservationSeed, resolveSceneSeed } from '@/lib/scene-reservation'
import { logGeneratedImage } from '@/services/work-log-service'
import { getRandomCharacterCandidates, pickRandomCharacters } from '@/lib/random-character-selection'
import { SCENE_IMAGE_GENERATED_EVENT } from '@/lib/scene-review-generation'
import {
    createSceneCustomCharacters,
    getSceneMultiCharacterNegativePromptMap,
    getSceneMultiCharacterPositionMap,
    getSceneMultiCharacterPromptMap,
    getVariantStackKey,
    selectSceneCharacters,
} from '@/lib/scene-character-prompts'

import i18n from '@/i18n'
import type { SceneCard, SceneCharacterSequenceEntry } from '@/stores/scene-store'
import type { RemoteGenerationSettings, RemoteSceneDraft } from '@/lib/remote-generation'
import type { RemoteResolvedWorkspace } from './remote-workspace'

/** "레퍼런스 → i2i" 싸이클의 2단계: 1단계 이미지를 원본으로, 캐릭터 레퍼런스 없이 다시 생성한다. */
export interface SceneSecondPassOptions {
    /** 1단계 이미지 (data URL) */
    sourceImage: string
    strength: number
    noise: number
    /** 1단계와 같은 시드 */
    seed: number
    /** 1단계에 쓰인 캐릭터 프롬프트. 없으면 그 씬이 평소 쓰는 캐릭터 */
    characterPromptIds?: string[]
    disableVibes: boolean
}

/** 이미지가 파일로 저장된 직후 알려주는 정보 */
export interface SceneImageSavedInfo {
    path: string
    seed: number
    characterPromptIds: string[]
}

export async function generateSceneImage(options: {
    presetId: string; scene: SceneCard; sequenceEntry?: SceneCharacterSequenceEntry | null;
    settings?: RemoteGenerationSettings; draft?: RemoteSceneDraft;
    workspace?: RemoteResolvedWorkspace;
    secondPass?: SceneSecondPassOptions;
    /** 이 이미지만 저장할 폴더 (지정하지 않으면 씬의 폴더) */
    saveFolder?: string;
    onSaved?: (info: SceneImageSavedInfo) => void;
    /** 씬 후처리 템플릿을 입히지 않는다 (i2i 싸이클 1단계 등 중간 결과) */
    skipPostprocess?: boolean;
    /** 가속 모드: 이 한 장을 맡은 계정. 주면 계정 순환·대체 없이 이 계정으로만 요청한다. */
    accountToken?: string;
    /** 가속 모드에서 진행 미리보기를 보여 주지 않는 장 (첫 계정만 보여 준다). */
    quietProgress?: boolean;
}): Promise<string | undefined> {
    const { scene, presetId: activePresetId, sequenceEntry = null } = options
    const { savePath, useStreaming: streamingView } = useSettingsStore.getState()
    const { addImageToScene, setStreamingData, setGenerationProgress } = useSceneStore.getState()
    const t = i18n.t.bind(i18n)
    // Get fresh generation store state
    const baseGenState = options.settings ? { ...useGenerationStore.getState(), ...options.settings } : useGenerationStore.getState()
    const secondPass = options.secondPass ?? null
    // 2단계는 설정 화면의 i2i 상태와 무관하게, 넘겨받은 1단계 이미지를 마스크 없는 i2i 원본으로 쓴다.
    const genState = secondPass
        ? { ...baseGenState, sourceImage: secondPass.sourceImage, strength: secondPass.strength, noise: secondPass.noise, mask: null, i2iMode: 'i2i' as const }
        : baseGenState

    // Get Character & Vibe Data (활성화된 이미지만 필터링)
    const referenceState = options.workspace ?? useCharacterStore.getState()
    const latestPromptStore = { ...useCharacterPromptStore.getState(), ...(options.workspace ? { characters: options.workspace.characters, positionEnabled: options.workspace.positionEnabled } : {}) }
    const latestSceneStore = useSceneStore.getState()
    const latestSettingsStore = useSettingsStore.getState()
    const sequenceMode = !!sequenceEntry
    // 캐릭터씬 · 예약대형 씬은 원본 작품의 씬 설정(의상 켜고 끄기 등)을 이어받는다.
    const sceneConfig = resolveSceneCharacterAddition(latestSceneStore, activePresetId, scene.id)
    const sceneAdditionMode = latestSettingsStore.sceneCharacterAdditionMode
    const originalAddition = latestSettingsStore.expertSceneCharacterAdditionsEnabled
        && (sceneAdditionMode !== 'preset' || latestSceneStore.sceneCharacterAdditionsEnabled)
        && (sceneConfig?.mode || 'preset') === sceneAdditionMode
        ? sceneConfig
        : null
    const sceneAddition = options.draft ? {
        mode: 'scene' as const, characterPromptIds: options.draft.characterPromptIds,
        characterReferenceIds: originalAddition?.mode === 'custom' ? [] : originalAddition?.characterReferenceIds || [],
        vibeReferenceIds: originalAddition?.mode === 'custom' ? [] : originalAddition?.vibeReferenceIds || [],
    } : originalAddition
    const usesCustomSceneCharacters = sceneAddition?.mode === 'custom'
    const uniqueIds = (ids: string[]) => Array.from(new Set(ids))
    const characterReferenceIds = sequenceMode
        ? sequenceEntry.characterReferenceIds
        : referenceState.characterImages.filter(img => img.enabled !== false).map(img => img.id)
    const vibeReferenceIds = sequenceMode
        ? sequenceEntry.vibeReferenceIds
        : referenceState.vibeImages.filter(img => img.enabled !== false).map(img => img.id)
    const randomCharacterCandidates = !options.draft && !sequenceMode
        && latestSettingsStore.expertSceneRandomCharactersEnabled
        && latestSettingsStore.sceneRandomCharactersActive
        ? getRandomCharacterCandidates(
            latestPromptStore.characters,
            latestPromptStore.groups,
            latestSettingsStore.sceneRandomCharacterMode,
            latestSettingsStore.sceneRandomCharacterIds,
            latestSettingsStore.sceneRandomCharacterGroupIds,
            latestSettingsStore.expertCharacterPromptGenderIndicatorEnabled
                ? latestSettingsStore.sceneRandomCharacterGender
                : 'all',
        )
        : []
    const maxCharacterPrompts = getModelCapabilities(genState.model).maxCharacterPrompts
    const randomCharacterIds = randomCharacterCandidates.length > 0
        ? pickRandomCharacters(
            randomCharacterCandidates,
            Math.min(latestSettingsStore.sceneRandomCharacterCount, maxCharacterPrompts),
        ).map(character => character.id)
        : null
    // 캐릭터씬(캐릭터 에셋 뽑기로 만든 프리셋)은 그 캐릭터 하나와, 만들 때 고른 레퍼런스만 쓴다.
    const assetPreset = latestSceneStore.presets.find(preset => preset.id === activePresetId)
    const assetBehaviour = !sequenceMode && !options.draft && assetBehaviourEnabled(assetPreset, latestSettingsStore)
    const characterAssetOverride = assetBehaviour
        ? resolveCharacterAssetOverride(
            assetPreset,
            true,
            latestPromptStore.characters.map(character => character.id),
            referenceState.characterImages.map(image => image.id),
        )
        : null
    const characterPromptIds = secondPass?.characterPromptIds
        // 2단계는 1단계와 같은 캐릭터를 쓴다 (랜덤 캐릭터를 다시 뽑지 않는다).
        ? secondPass.characterPromptIds
        : sequenceMode
            ? sequenceEntry.characterPromptIds
            : characterAssetOverride?.characterPromptIds
                ?? randomCharacterIds
                ?? latestPromptStore.characters.filter(character => character.enabled).map(character => character.id)
    // 2단계에서는 캐릭터 레퍼런스를 보내지 않는다. 사용자의 레퍼런스 켜짐 상태 자체는 바꾸지 않는다.
    const finalCharacterReferenceIds = secondPass ? [] : uniqueIds([
        ...(characterAssetOverride ? characterAssetOverride.characterReferenceIds : characterReferenceIds),
        ...(usesCustomSceneCharacters ? [] : sceneAddition?.characterReferenceIds || []),
    ])
    const finalVibeReferenceIds = secondPass?.disableVibes ? [] : uniqueIds([
        ...vibeReferenceIds,
        ...(usesCustomSceneCharacters ? [] : sceneAddition?.vibeReferenceIds || []),
    ])
    const finalCharacterPromptIds = uniqueIds([
        ...characterPromptIds,
        ...(usesCustomSceneCharacters ? [] : sceneAddition?.characterPromptIds || []),
    ])
    const mainCharacterPromptIds = uniqueIds([
        ...characterPromptIds,
        ...(sceneAddition?.mode === 'preset' ? sceneAddition.characterPromptIds : []),
    ])
    const latestCharStore = referenceState
    const characterImages = latestCharStore.characterImages.filter(img => finalCharacterReferenceIds.includes(img.id) && (img.filePath || img.base64 || img.cacheKey))
    const vibeImages = latestCharStore.vibeImages.filter(img => finalVibeReferenceIds.includes(img.id) && (img.filePath || img.base64 || img.encodedVibe || img.encodedVibePath))
    const requestedVariantIndex = !options.draft && latestSettingsStore.expertSceneCharacterVariantOverrideEnabled
        && latestSettingsStore.expertCharacterPromptVariantsEnabled
        ? sceneConfig?.characterVariantIndex
        : undefined
    const costumeOverride = !options.draft && latestSettingsStore.expertSceneCharacterCostumeOverrideEnabled
        && latestSettingsStore.expertCharacterPromptLayoutEnabled
        ? sceneConfig?.characterCostumeEnabled
        : undefined
    const selectedCharacters = selectSceneCharacters(
        latestPromptStore.characters,
        finalCharacterPromptIds,
        requestedVariantIndex,
    )
    const mainCharacters = selectSceneCharacters(
        latestPromptStore.characters,
        mainCharacterPromptIds,
        requestedVariantIndex,
    )
    const characterPrompts = [
        ...selectedCharacters,
        ...(options.draft ? createSceneCustomCharacters(scene.id, options.draft.npcs) : usesCustomSceneCharacters
            ? createSceneCustomCharacters(scene.id, sceneAddition?.customCharacters)
            : []),
    ].slice(0, maxCharacterPrompts)
    const slots = options.draft?.multiCharacterSlots ?? (latestSettingsStore.expertSceneMultiCharacterEnabled ? scene.multiCharacterSlots : undefined)
    const multiCharacterPromptMap = getSceneMultiCharacterPromptMap(
        slots,
        characterPrompts,
        latestPromptStore.characters,
    )
    const multiCharacterNegativePromptMap = getSceneMultiCharacterNegativePromptMap(
        slots,
        characterPrompts,
        latestPromptStore.characters,
    )
    const multiCharacterPositionMap = getSceneMultiCharacterPositionMap(
        slots,
        characterPrompts,
        latestPromptStore.characters,
    )

    if (!options.draft && (sequenceMode || requestedVariantIndex !== undefined)) {
        const selectedStackKeys = new Set(characterPrompts.map(character => getVariantStackKey(character)))
        const activeVariantIds = new Set(characterPrompts.map(character => character.id))
        useCharacterPromptStore.setState(state => {
            let changed = false
            const characters = state.characters.map(character => {
                if (!selectedStackKeys.has(getVariantStackKey(character))) return character
                const enabled = activeVariantIds.has(character.id)
                if (character.enabled === enabled) return character
                changed = true
                return { ...character, enabled }
            })
            return changed ? { characters } : {}
        })
    }

    // Determine Seed (Randomize if not locked)
    // If seed is 0, treat it as "random seed" request
    let finalSeed = genState.seedLocked ? genState.seed : Math.floor(Math.random() * 4294967295)
    if (finalSeed === 0) {
        finalSeed = Math.floor(Math.random() * 4294967295)
    }
    // 예약대형: 예약할 때 정한 시드 방식(고정 값 또는 씬마다 랜덤)이 메인의 시드 설정보다 앞선다.
    const reservedSeed = assetBehaviour ? reservationSeed(assetPreset?.characterAsset) : null
    // 그다음이 씬에 고정한 시드(씬 카드 우클릭 > 시드값 고정), 마지막이 메인의 시드 설정이다.
    finalSeed = resolveSceneSeed({
        mainSeed: finalSeed,
        reservedSeed,
        sceneFixedSeed: scene.fixedSeed,
        secondPassSeed: secondPass?.seed,
    })

    // Helper function to round to nearest multiple of 64 (NovelAI requirement)
    const roundTo64 = (value: number): number => Math.round(value / 64) * 64

    // Scene output must remain independent from the main generator resolution.
    let finalWidth = roundTo64(scene.width && scene.width > 0 ? scene.width : 832)
    let finalHeight = roundTo64(scene.height && scene.height > 0 ? scene.height : 1216)

    if (genState.sourceImage) {
        // Extract dimensions from base64 image
        try {
            const img = new Image()
            await new Promise<void>((resolve, reject) => {
                img.onload = () => resolve()
                img.onerror = () => reject(new Error('Failed to load source image'))
                img.src = genState.sourceImage!
            })
            // Round source image dimensions to multiples of 64
            finalWidth = roundTo64(img.width)
            finalHeight = roundTo64(img.height)
            console.log(`[SceneGeneration] Using source image dimensions: ${img.width}x${img.height} → ${finalWidth}x${finalHeight}`)
            // MEMORY: Clear image reference
            img.src = ''
        } catch (e) {
            console.warn('[SceneGeneration] Failed to get source image dimensions, using scene/global resolution')
        }
    }

    const params = await buildGenerationRequest({
        fragmentResolver: options.workspace?.fragmentResolver,
        positiveParts: [
            { value: genState.basePrompt, fixed: true },
            { value: genState.sourceImage && genState.mask && genState.i2iMode === 'inpaint' ? genState.inpaintingPrompt : '' },
            { value: genState.additionalPrompt },
            { value: scene.scenePrompt },
            { value: genState.detailPrompt },
        ],
        negativeParts: [
            { value: genState.negativePrompt },
            { value: scene.sceneNegativePrompt || '' },
        ],
        characterInputs: characterPrompts.map(character => ({
            character,
            appendedPrompts: multiCharacterPromptMap.get(character.id),
            appendedNegativePrompts: multiCharacterNegativePromptMap.get(character.id),
            costumeEnabled: costumeOverride,
            position: multiCharacterPositionMap.get(character.id) || character.position,
        })),
        mainCharacterInputs: mainCharacters.map(character => ({ character })),
        characterPromptLayoutEnabled: latestSettingsStore.expertCharacterPromptLayoutEnabled,
        characterPositionEnabled: latestPromptStore.positionEnabled || multiCharacterPositionMap.size > 0,
        characterImages,
        vibeImages,
        model: genState.model,
        width: finalWidth,
        height: finalHeight,
        steps: genState.steps,
        cfgScale: genState.cfgScale,
        cfgRescale: genState.cfgRescale,
        sampler: genState.sampler,
        scheduler: genState.scheduler,
        smea: genState.smea,
        smeaDyn: genState.smeaDyn,
        variety: genState.variety ?? false,
        modelMode: genState.modelMode,
        seed: finalSeed,
        sourceImage: genState.sourceImage || undefined,
        strength: genState.strength,
        noise: genState.noise,
        mask: genState.mask || undefined,
        imageFormat: latestSettingsStore.imageFormat,
        qualityToggle: genState.qualityToggle,
        qualityTagPreset: genState.qualityTagPreset,
        ucPreset: genState.ucPreset,
        transparentBackground: genState.transparentBackground,
        promptWhitespaceMode: latestSettingsStore.promptWhitespaceMode,
        removeEmptyPromptSeparators: latestSettingsStore.removeEmptyPromptSeparators,
        insertBlankLinesBetweenPromptParts: latestSettingsStore.insertBlankLinesBetweenPromptParts,
        weakenGeneralWeight: latestSettingsStore.weakenGeneralTags ? latestSettingsStore.generalTagWeight : null,
        promptParts: {
            base: genState.basePrompt,
            additional: genState.additionalPrompt,
            detail: genState.detailPrompt,
            negative: genState.negativePrompt,
            inpainting: genState.inpaintingPrompt,
        },
    })

    const streamMimeType = params.imageFormat === 'webp' ? 'image/webp' : 'image/png'
    const requestWithToken = async (generationToken: string) => {
        if (!streamingView) return generateImage(generationToken, params)
        // Streaming Generation - real-time preview updates
        return generateImageStream(generationToken, params, (progress, image) => {
            if (options.quietProgress) return
            if (image) {
                setStreamingData(scene.id, `data:${streamMimeType};base64,${image}`, progress / 100)
            } else {
                // Progress-only update
                setStreamingData(scene.id, null, progress / 100)
            }
        })
    }
    const result = options.accountToken
        ? await requestWithToken(options.accountToken)
        : await useAuthStore.getState().runGenerationWithAccountFallback(requestWithToken)

    // Persist newly encoded vibes before releasing transient source data.
    if (result.encodedVibes && result.encodedVibes.length > 0) {
        const { vibeImages: storedVibes, updateVibeImage } = useCharacterStore.getState()
        if (result.encodedVibeIndices) {
            result.encodedVibeIndices.forEach((sourceIndex, encodedIndex) => {
                const selected = vibeImages[sourceIndex]
                if (selected && result.encodedVibes?.[encodedIndex]) {
                    updateVibeImage(selected.id, { encodedVibe: result.encodedVibes[encodedIndex] })
                }
            })
        } else {
            let encodedIndex = 0
            for (let vi = 0; vi < storedVibes.length && encodedIndex < result.encodedVibes.length; vi++) {
                if (!storedVibes[vi].encodedVibe && !storedVibes[vi].encodedVibePath) {
                    updateVibeImage(storedVibes[vi].id, { encodedVibe: result.encodedVibes[encodedIndex] })
                    encodedIndex++
                }
            }
        }
    }

    // Reference originals are needed only while the API request is active.
    params.charImages = []
    params.charImagePaths = []
    params.vibeImages = []
    params.vibeImagePaths = []
    params.vibeEncodedPaths = []
    params.preEncodedVibes = []
    characterImages.length = 0
    vibeImages.length = 0
    useCharacterStore.getState().releaseImageData()

    // NOTE: Removed isGenerating check here - it causes a race condition.
    // When queueCount changes to 0, useEffect re-runs and sets isGenerating=false
    // before the current generation finishes saving.

    if (result.success && result.imageData) {
        // Get preset name for folder structure
        const currentPreset = useSceneStore.getState().presets.find(p => p.id === activePresetId)
        const safePresetName = (currentPreset?.name || 'Default').replace(/[<>:"/\\|?*]/g, '_').trim()
        // Sanitize scene name for folder name
        const safeSceneName = scene.name.replace(/[<>:"/\\|?*]/g, '_').trim() || 'Untitled_Scene'
        const { imageFormat } = useSettingsStore.getState()
        const fileExt = imageFormat === 'webp' ? 'webp' : 'png'
        const fileName = `${fileNamePrefix()}_SCENE_${Date.now()}.${fileExt}`

        try {
            // "EXIF 제거"가 켜져 있으면 메타데이터를 지운 바이트를 쓴다.
            const binaryData = await imageBytesForSave(result.imageData, fileExt)

            const { useAbsolutePath } = useSettingsStore.getState()
            let fullPath: string
            let sceneFolderPath: string
            // 예약대형은 정해 둔 폴더에 저장한다: 아직 없으면 만든다 (없다고 기본 위치로 새지 않게).
            if (assetBehaviour && assetPreset?.characterAsset?.reservation && scene.folderPath && !options.saveFolder) {
                await mkdir(scene.folderPath, { recursive: true })
            }
            const existingSceneFolderPath = scene.folderPath && await exists(scene.folderPath)
                ? scene.folderPath
                : null

            if (options.saveFolder) {
                // 이 한 장만 다른 폴더에 저장한다 (예약대형의 i2i). 씬이 기억하는 폴더는 바꾸지 않는다.
                await mkdir(options.saveFolder, { recursive: true })
                fullPath = await join(options.saveFolder, fileName)
                await writeFile(fullPath, binaryData)
                sceneFolderPath = scene.folderPath || options.saveFolder
            } else if (existingSceneFolderPath) {
                sceneFolderPath = existingSceneFolderPath
                fullPath = await join(sceneFolderPath, fileName)
                await writeFile(fullPath, binaryData)
            } else if (useAbsolutePath && savePath) {
                // Save to absolute path: savePath/NAIS_Scene/presetName/sceneName/
                const naisSceneDir = await join(savePath, sceneDirName())
                const presetDir = await join(naisSceneDir, safePresetName)
                const sceneDir = await join(presetDir, safeSceneName)
                sceneFolderPath = sceneDir

                if (!(await exists(naisSceneDir))) {
                    await mkdir(naisSceneDir, { recursive: true })
                }
                if (!(await exists(presetDir))) {
                    await mkdir(presetDir, { recursive: true })
                }
                if (!(await exists(sceneDir))) {
                    await mkdir(sceneDir, { recursive: true })
                }

                fullPath = await join(sceneDir, fileName)
                await writeFile(fullPath, binaryData)
            } else {
                // Save to Pictures/NAIS_Scene/presetName/sceneName/
                const baseDir = await pictureDir()
                const presetSceneDir = `${sceneDirName()}/${safePresetName}/${safeSceneName}`

                const naisSceneDir = sceneDirName()
                if (!(await exists(naisSceneDir, { baseDir: BaseDirectory.Picture }))) {
                    await mkdir(naisSceneDir, { baseDir: BaseDirectory.Picture })
                }

                const presetDirPath = `${sceneDirName()}/${safePresetName}`
                if (!(await exists(presetDirPath, { baseDir: BaseDirectory.Picture }))) {
                    await mkdir(presetDirPath, { baseDir: BaseDirectory.Picture })
                }

                if (!(await exists(presetSceneDir, { baseDir: BaseDirectory.Picture }))) {
                    await mkdir(presetSceneDir, { baseDir: BaseDirectory.Picture })
                }

                await writeFile(`${presetSceneDir}/${fileName}`, binaryData, { baseDir: BaseDirectory.Picture })
                fullPath = await join(baseDir, presetSceneDir, fileName)
                sceneFolderPath = await join(baseDir, presetSceneDir)
            }

            // Notify HistoryPanel immediately (file path only — no base64 needed,
            // HistoryPanel uses convertFileSrc for file-based images)
            window.dispatchEvent(new CustomEvent(SCENE_IMAGE_GENERATED_EVENT, {
                detail: { path: fullPath, presetId: activePresetId, sceneId: scene.id }
            }))

            addImageToScene(activePresetId, scene.id, fullPath, sceneFolderPath)
            // 씬에 후처리 템플릿이 지정돼 있으면 마지막에 자동으로 입힌다 (원본은 그대로, 씬 폴더/후처리 에 저장).
            if (!options.skipPostprocess) postprocessAfterSceneGeneration(activePresetId, scene.id, fullPath)
            logGeneratedImage(genState.model)
            options.onSaved?.({ path: fullPath, seed: finalSeed, characterPromptIds: [...characterPromptIds] })

        } catch (saveError) {
            console.error('Failed to save scene image file:', saveError)
            // DON'T add base64 image to store - it will exceed localStorage quota
            // Just show error and continue
            toast({ title: t('common.saveFailed', '파일 저장 실패'), description: String(saveError), variant: 'destructive' })
        }

        // Refresh Anlas balance after each image
        useAuthStore.getState().refreshAnlas()

        // Update progress counter
        const currentState = useSceneStore.getState()
        setGenerationProgress(currentState.completedCount + 1, currentState.totalQueuedCount)

    } else {
        console.error('Generation failed:', result.error)
        toast({ title: t('common.error', '오류'), description: result.error || 'Generation failed', variant: 'destructive' })
        // Don't stop on single failure, continue queue
    }

    return result.success && result.imageData ? (result.imageData.startsWith('data:') ? result.imageData : `data:${streamMimeType};base64,${result.imageData}`) : undefined
}
