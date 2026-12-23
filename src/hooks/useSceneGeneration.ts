import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { toast } from '@/components/ui/use-toast'
import { useSceneStore } from '@/stores/scene-store'
import { useGenerationStore } from '@/stores/generation-store'
import { useSettingsStore } from '@/stores/settings-store'
import { calculateGenerationDelay } from '@/lib/generation-delay'
import { useAuthStore } from '@/stores/auth-store'
import { getAccelerationTokens } from '@/lib/auth-token-list'
import { useCharacterStore } from '@/stores/character-store'
import { notifyGenerationDone } from '@/lib/generation-notify'
import { generateSceneImage } from '@/services/scene-generation'
import { isRemoteSceneQueueRunning } from '@/services/remote-scene-queue'
import {
    ensureSceneI2iCycle,
    isSceneI2iFirstPass,
    recordSceneI2iFirstPass,
    resetSceneI2iCycle,
    runSceneI2iSecondPass,
} from '@/services/scene-ref-i2i-cycle'


// Module-level variable to prevent concurrent processing
let isProcessing = false

export function useSceneGeneration() {
    const { t } = useTranslation()
    const token = useAuthStore(state => state.token)
    const { savePath, streamingView } = useSettingsStore(useShallow(state => ({
        savePath: state.savePath,
        streamingView: state.useStreaming,
    })))

    // NOTE: Do NOT use useGenerationStore() hook here — it subscribes to ALL store
    // changes (prompt typing, preview image, etc.) causing unnecessary re-renders.
    // Use useGenerationStore.getState() inside processQueue instead.

    const {
        isGenerating,
        setIsGenerating,
        activePresetId,
        getNextCharacterSequenceScene,
        getHasMoreSceneGeneration,
        addImageToScene,
        setStreamingData,
        initGenerationProgress,
        setGenerationProgress,
        completedCount,
        totalQueuedCount,
        generationSessionId
    } = useSceneStore(useShallow(state => ({
        isGenerating: state.isGenerating,
        setIsGenerating: state.setIsGenerating,
        activePresetId: state.activePresetId,
        getNextCharacterSequenceScene: state.getNextCharacterSequenceScene,
        getHasMoreSceneGeneration: state.getHasMoreSceneGeneration,
        addImageToScene: state.addImageToScene,
        setStreamingData: state.setStreamingData,
        initGenerationProgress: state.initGenerationProgress,
        setGenerationProgress: state.setGenerationProgress,
        completedCount: state.completedCount,
        totalQueuedCount: state.totalQueuedCount,
        generationSessionId: state.generationSessionId,
    })))

    useEffect(() => {
        // 취소는 진행 중인 API 호출이 끝날 때까지 isGenerating을 유지한다. 그 호출이 끝난 시점에
        // 여기서 직접 마무리한다: 효과가 다시 실행되기를 기다리면, 다시 실행되는 순서에 따라
        // "취소 중" 상태로 남을 수 있다.
        const finishCancelledSession = () => {
            if (!useSceneStore.getState().isCancelling) return
            if (useGenerationStore.getState().generatingMode === 'scene') {
                useGenerationStore.getState().setGeneratingMode(null)
            }
            setIsGenerating(false)
        }

        const processQueue = async (sessionId: number) => {
            // CRITICAL: Prevent concurrent API requests (429 error fix)
            // Check and SET immediately to prevent race condition
            if (isProcessing || isRemoteSceneQueueRunning()) {
                return
            }
            
            // Session check: If session changed, this processQueue is stale
            if (sessionId !== useSceneStore.getState().generationSessionId) {
                isProcessing = false
                return
            }
            
            isProcessing = true

            // Check if cancelled - if so, stop generation after current API call completes
            const sceneState = useSceneStore.getState()
            if (sceneState.isCancelling || !isGenerating) {
                // If scene generation stopped or cancelled, ensure global mode is cleared
                if (useGenerationStore.getState().generatingMode === 'scene') {
                    useGenerationStore.getState().setGeneratingMode(null)
                }
                setIsGenerating(false)  // This will also reset isCancelling
                isProcessing = false
                return
            }

            // Conflict Check: If Main Mode is generating, stop Scene Mode
            if (useGenerationStore.getState().generatingMode === 'main') {
                setIsGenerating(false)
                isProcessing = false  // CRITICAL: Reset flag on early return
                toast({
                    title: t('common.error', '오류'),
                    description: t('generate.conflictMain', '메인 모드에서 생성 중입니다.'),
                    variant: 'destructive'
                })
                return
            }

            // Set global mode to scene
            if (useGenerationStore.getState().generatingMode !== 'scene') {
                useGenerationStore.getState().setGeneratingMode('scene')
            }

            if (!activePresetId || !token) {
                setIsGenerating(false)
                isProcessing = false  // CRITICAL: Reset flag on early return
                // 아무 말 없이 멈추면 원인을 알 수 없어서, 왜 시작하지 못했는지 알린다.
                toast({
                    title: t('common.error', '오류'),
                    description: !token
                        ? t('generate.noTokenScene', '로그인된 NovelAI 계정이 없어서 씬 생성을 시작하지 못했어요. 설정 › API에서 토큰을 확인해 주세요.')
                        : t('generate.noPresetScene', '고른 작품이 없어서 씬 생성을 시작하지 못했어요.'),
                    variant: 'destructive',
                })
                return
            }

            // Double-check session before modifying queue
            if (sessionId !== useSceneStore.getState().generationSessionId) {
                isProcessing = false
                return
            }

            // "레퍼런스 → i2i" 싸이클: 이 세션이 시작될 때의 설정으로 켜짐 여부를 정한다.
            ensureSceneI2iCycle(sessionId)

            const nextGeneration = getNextCharacterSequenceScene(activePresetId)
            const scene = nextGeneration?.scene
            const sequenceEntry = nextGeneration?.entry ?? null

            if (!scene) {
                // 예약이 모두 끝났다. 싸이클이 켜져 있으면 1단계 이미지마다 레퍼런스 없는 i2i를 이어서 만든다.
                // 그동안 isProcessing과 isGenerating은 그대로 두어 취소 버튼과 진행 표시가 계속 동작한다.
                const secondPass = await runSceneI2iSecondPass(sessionId, activePresetId)
                if (secondPass === 'cancelled' || secondPass === 'failed') {
                    if (useGenerationStore.getState().generatingMode === 'scene') {
                        useGenerationStore.getState().setGeneratingMode(null)
                    }
                    setIsGenerating(false)
                    setGenerationProgress(0, 0)
                    isProcessing = false
                    useCharacterStore.getState().releaseImageData(true)
                    return
                }
                setIsGenerating(false)
                // Global mode will be cleared by the effect or next loop
                useGenerationStore.getState().setGeneratingMode(null)

                // Reset progress
                setGenerationProgress(0, 0)
                isProcessing = false  // CRITICAL: Reset flag
                // Release character/vibe base64 from memory after all scene generation completes
                useCharacterStore.getState().releaseImageData(true)
                toast({ title: t('generate.complete', '생성 완료'), description: t('generate.allComplete', '모든 예약된 작업이 완료되었습니다.'), variant: 'success' })
                notifyGenerationDone(t('generate.complete', '생성 완료'), t('generate.allComplete', '모든 예약된 작업이 완료되었습니다.'))
                return
            }

            // Note: isProcessing is already set at the start of processQueue

            // Start Streaming State for this scene
            setStreamingData(scene.id, null, 0)

            try {
                // 가속 모드: 계정 수만큼 예약을 더 꺼내 각 계정이 한 장씩 동시에 만든다.
                // 꺼져 있거나 계정이 하나면 평소처럼 한 장씩 만든다.
                const { accelerationEnabled, accelerationExcludedTokens } = useSettingsStore.getState()
                const authState = useAuthStore.getState()
                const accelerationTokens = getAccelerationTokens(
                    accelerationEnabled,
                    authState.token,
                    authState.tokens,
                    accelerationExcludedTokens,
                )
                const burst = [{ scene, sequenceEntry }]
                while (burst.length < accelerationTokens.length) {
                    const extra = getNextCharacterSequenceScene(activePresetId)
                    if (!extra?.scene) break
                    burst.push({ scene: extra.scene, sequenceEntry: extra.entry ?? null })
                }
                await Promise.all(burst.map(async (item, slot) => await generateSceneImage({
                    presetId: activePresetId,
                    scene: item.scene,
                    sequenceEntry: item.sequenceEntry,
                    onSaved: info => recordSceneI2iFirstPass(sessionId, item.scene.id, item.sequenceEntry, info),
                    // i2i 싸이클의 1단계는 중간 결과라 후처리하지 않는다 (2단계 결과에 입힌다).
                    skipPostprocess: isSceneI2iFirstPass(sessionId),
                    ...(accelerationTokens.length >= 2
                        ? { accountToken: accelerationTokens[slot], quietProgress: slot > 0 }
                        : {}),
                })))

                // Reset Streaming Data
                setStreamingData(null, null, 0)

                // Check if there are more scenes to process AND session is still valid
                const sceneState = useSceneStore.getState()
                const sessionStillValid = sessionId === sceneState.generationSessionId
                const hasMoreScenes = sessionStillValid &&
                    sceneState.isGenerating &&
                    sceneState.getHasMoreSceneGeneration(activePresetId)

                // Apply generation delay only if there are more scenes
                if (hasMoreScenes) {
                    const { generationDelay, generationDelayJitter } = useSettingsStore.getState()
                    const delay = calculateGenerationDelay(generationDelay, generationDelayJitter)
                    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
                }

                // CRITICAL: Release processing lock AFTER delay
                isProcessing = false

                // Continue Queue - only if still generating AND same session
                const latestState = useSceneStore.getState()
                if (latestState.isGenerating && sessionId === latestState.generationSessionId) {
                    processQueue(sessionId)
                } else {
                    finishCancelledSession()
                }

            } catch (e) {
                console.error('Process queue error:', e)
                useCharacterStore.getState().releaseImageData()
                isProcessing = false
                setStreamingData(null, null, 0)

                // Check if session is still valid before retrying
                const latestState = useSceneStore.getState()
                if (sessionId !== latestState.generationSessionId) {
                    finishCancelledSession()
                    return  // Session invalidated, don't retry
                }

                // Check if it's a 429 error and retry after delay
                const errorMessage = String(e)
                if (errorMessage.includes('429') || errorMessage.toLowerCase().includes('too many requests')) {
                    console.log('429 error detected, retrying after 3 seconds...')
                    await new Promise(resolve => setTimeout(resolve, 3000))
                    const retryState = useSceneStore.getState()
                    if (retryState.isGenerating && sessionId === retryState.generationSessionId) {
                        processQueue(sessionId)
                    }
                } else {
                    toast({ title: t('common.error', '오류'), description: errorMessage, variant: 'destructive' })
                    setIsGenerating(false)
                }
            }
        }

        if (isGenerating && !isProcessing) {
            // Initialize progress tracking when generation starts
            if (completedCount === 0 && totalQueuedCount === 0) {
                initGenerationProgress()
            }
            // Pass current session ID to processQueue
            processQueue(generationSessionId)
        }
    }, [isGenerating, activePresetId, token, savePath, t, addImageToScene, getNextCharacterSequenceScene, getHasMoreSceneGeneration, setIsGenerating, streamingView, setStreamingData, initGenerationProgress, setGenerationProgress, completedCount, totalQueuedCount, generationSessionId])

    // Reset processing when generation stops
    useEffect(() => {
        if (!isGenerating) {
            isProcessing = false
            resetSceneI2iCycle()
            useCharacterStore.getState().releaseImageData(true)
        }
    }, [isGenerating])

    return {
        isGenerating
    }
}
