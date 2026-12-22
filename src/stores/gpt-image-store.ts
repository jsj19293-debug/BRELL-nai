import { create } from 'zustand'
import { invoke } from '@tauri-apps/api/core'
import { writeFile, mkdir, exists, BaseDirectory } from '@tauri-apps/plugin-fs'
import { pictureDir, join } from '@tauri-apps/api/path'
import { toast } from '@/components/ui/use-toast'
import { useSettingsStore } from '@/stores/settings-store'
import { fileNamePrefix, outputDirName } from '@/lib/storage-naming'
import { imageBytesForSave } from '@/lib/save-image-bytes'
import {
    buildGptImageBody,
    friendlyGptError,
    gptRetryDelay,
    GPT_MAX_ATTEMPTS,
    GPT_MAX_REFS,
    isGptImageError,
    isRetryableGptError,
    type GptImageRef,
    type GptImageRequest,
} from '@/lib/gpt-image'

export interface GptAuthStatus {
    ready: boolean
    email?: string | null
    plan?: string | null
    reason?: string | null
}

export interface GptJob {
    id: string
    state: 'running' | 'retrying' | 'done' | 'failed' | 'cancelled'
    prompt: string
    size: string
    model: string
    refCount: number
    edit: boolean
    startedAt: number
    finishedAt?: number
    attempt: number
    retryAt?: number
    error?: string
    filePath?: string
    revisedPrompt?: string
}

export interface GptSavedImage {
    path: string
    prompt: string
    createdAt: number
}

interface GptForm {
    prompt: string
    size: string
    quality: string
    model: string
    mode: 'direct' | 'auto'
    count: number
}

interface GptRefItem extends GptImageRef { key: string }

interface GptImageState extends GptForm {
    status: GptAuthStatus | null
    jobs: GptJob[]
    images: GptSavedImage[]
    refs: GptRefItem[]
    edit: GptImageRef | null
    setForm: (patch: Partial<GptForm>) => void
    addRefs: (refs: GptImageRef[]) => void
    removeRef: (key: string) => void
    clearRefs: () => void
    setEdit: (ref: GptImageRef | null) => void
    checkStatus: () => Promise<void>
    generate: () => Promise<void>
    retry: (jobId: string) => void
    cancel: (jobId: string) => void
    clearFinished: () => void
    removeImage: (path: string) => void
}

const FORM_KEY = 'nightmare.gpt.form'
const IMAGES_KEY = 'nightmare.gpt.images'
const KEEP_FINISHED = 60
const KEEP_IMAGES = 500
const DEFAULT_FORM: GptForm = { prompt: '', size: 'auto', quality: 'auto', model: 'gpt-5.6-luna', mode: 'direct', count: 1 }

const loadJson = <T,>(key: string, fallback: T): T => {
    try {
        const value = JSON.parse(localStorage.getItem(key) ?? 'null')
        return value ?? fallback
    } catch {
        return fallback
    }
}

// 작업별 요청(다시 시도용)과 취소 표시는 화면에 그릴 필요가 없어 저장소 밖에 둔다.
const requests = new Map<string, GptImageRequest>()
const cancelled = new Set<string>()

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function saveGptImage(imageBase64: string): Promise<string> {
    const bytes = await imageBytesForSave(imageBase64, 'png')
    const now = new Date()
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const fileName = `${fileNamePrefix()}_GPT_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`
    const { savePath, useAbsolutePath } = useSettingsStore.getState()
    const outputDir = savePath || outputDirName()
    if (useAbsolutePath) {
        const dir = await join(outputDir, 'GPT', day)
        if (!await exists(dir)) await mkdir(dir, { recursive: true })
        const fullPath = await join(dir, fileName)
        await writeFile(fullPath, bytes)
        return fullPath
    }
    const relativeDir = `${outputDir}/GPT/${day}`
    if (!await exists(relativeDir, { baseDir: BaseDirectory.Picture })) {
        await mkdir(relativeDir, { baseDir: BaseDirectory.Picture, recursive: true })
    }
    await writeFile(`${relativeDir}/${fileName}`, bytes, { baseDir: BaseDirectory.Picture })
    return join(await pictureDir(), outputDir, 'GPT', day, fileName)
}

export const useGptImageStore = create<GptImageState>((set, get) => {
    const patchJob = (id: string, patch: Partial<GptJob>) => set(state => {
        const jobs = state.jobs.map(job => job.id === id ? { ...job, ...patch } : job)
        const finished = jobs.filter(job => job.state === 'done' || job.state === 'failed' || job.state === 'cancelled')
        const drop = new Set(finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)).map(job => job.id))
        for (const dropped of drop) requests.delete(dropped)
        return { jobs: drop.size ? jobs.filter(job => !drop.has(job.id)) : jobs }
    })
    const job = (id: string) => get().jobs.find(item => item.id === id)

    const run = async (id: string, request: GptImageRequest) => {
        const body = buildGptImageBody(request)
        let forced = false
        for (let attempt = 1; attempt <= GPT_MAX_ATTEMPTS; attempt++) {
            if (!job(id) || cancelled.has(id)) return
            patchJob(id, { attempt })
            try {
                const result = await invoke<{ imageBase64: string, revisedPrompt?: string | null }>('gpt_generate_image', {
                    id,
                    body,
                    forceRefresh: forced,
                })
                if (cancelled.has(id)) return
                let filePath: string
                try {
                    filePath = await saveGptImage(result.imageBase64)
                } catch (saveError) {
                    patchJob(id, { state: 'failed', error: `그림을 저장하지 못했어요: ${friendlyGptError(saveError)}`, finishedAt: Date.now() })
                    return
                }
                patchJob(id, { state: 'done', filePath, revisedPrompt: result.revisedPrompt ?? undefined, finishedAt: Date.now(), error: undefined })
                const images = [{ path: filePath, prompt: request.prompt, createdAt: Date.now() }, ...get().images].slice(0, KEEP_IMAGES)
                set({ images })
                localStorage.setItem(IMAGES_KEY, JSON.stringify(images))
                return
            } catch (error) {
                if (cancelled.has(id) || (isGptImageError(error) && error.kind === 'cancelled')) return
                // 로그인이 거절되면(401) 토큰을 한 번 새로 받아 바로 다시 해 본다.
                if (isGptImageError(error) && error.kind === 'http' && error.status === 401 && !forced) {
                    forced = true
                    attempt--
                    continue
                }
                if (!isRetryableGptError(error) || attempt === GPT_MAX_ATTEMPTS) {
                    patchJob(id, { state: 'failed', error: friendlyGptError(error), finishedAt: Date.now() })
                    toast({ title: 'GPT 생성 실패', description: friendlyGptError(error), variant: 'destructive' })
                    return
                }
                const wait = gptRetryDelay(attempt, isGptImageError(error) ? error.retryAfterMs : 0)
                patchJob(id, { state: 'retrying', error: friendlyGptError(error), retryAt: Date.now() + wait })
                await sleep(wait)
                if (cancelled.has(id)) return
                if (job(id)?.state === 'retrying') patchJob(id, { state: 'running', retryAt: undefined })
            }
        }
    }

    const start = (request: GptImageRequest, count: number) => {
        const n = Math.max(1, Math.min(100, Math.round(count) || 1))
        const created: GptJob[] = []
        for (let i = 0; i < n; i++) {
            const id = crypto.randomUUID()
            requests.set(id, request)
            created.push({
                id,
                state: 'running',
                prompt: request.prompt,
                size: request.size,
                model: request.model,
                refCount: request.refs.length,
                edit: !!request.edit,
                startedAt: Date.now(),
                attempt: 1,
            })
        }
        set(state => ({ jobs: [...state.jobs, ...created] }))
        for (const item of created) void run(item.id, request)
    }

    return {
        ...DEFAULT_FORM,
        ...loadJson<Partial<GptForm>>(FORM_KEY, {}),
        status: null,
        jobs: [],
        images: loadJson<GptSavedImage[]>(IMAGES_KEY, []),
        refs: [],
        edit: null,

        setForm: (patch) => {
            set(patch)
            const { prompt, size, quality, model, mode, count } = get()
            localStorage.setItem(FORM_KEY, JSON.stringify({ prompt, size, quality, model, mode, count }))
        },
        addRefs: (refs) => set(state => ({
            refs: [...state.refs, ...refs.map(ref => ({ ...ref, key: Math.random().toString(36).slice(2) }))].slice(0, GPT_MAX_REFS),
        })),
        removeRef: (key) => set(state => ({ refs: state.refs.filter(ref => ref.key !== key) })),
        clearRefs: () => set({ refs: [] }),
        setEdit: (edit) => set({ edit }),

        checkStatus: async () => {
            try {
                set({ status: await invoke<GptAuthStatus>('gpt_auth_status') })
            } catch (error) {
                set({ status: { ready: false, reason: String(error) } })
            }
        },

        generate: async () => {
            const state = get()
            const prompt = state.prompt.trim()
            if (!prompt) {
                toast({ title: '무엇을 그릴지 적어 주세요' })
                return
            }
            const refs = state.refs.slice(0, state.edit ? GPT_MAX_REFS - 1 : GPT_MAX_REFS).map(({ b64, mime, name }) => ({ b64, mime, name }))
            start({
                prompt,
                size: state.size,
                quality: state.quality,
                model: state.model,
                mode: state.mode,
                refs,
                ...(state.edit ? { edit: state.edit } : {}),
            }, state.count)
        },
        retry: (jobId) => {
            const request = requests.get(jobId)
            if (request) start(request, 1)
        },
        cancel: (jobId) => {
            const target = job(jobId)
            if (!target || (target.state !== 'running' && target.state !== 'retrying')) return
            cancelled.add(jobId)
            void invoke('gpt_cancel_image', { id: jobId }).catch(() => undefined)
            patchJob(jobId, { state: 'cancelled', finishedAt: Date.now() })
        },
        clearFinished: () => set(state => {
            for (const item of state.jobs) {
                if (item.state !== 'running' && item.state !== 'retrying') requests.delete(item.id)
            }
            return { jobs: state.jobs.filter(item => item.state === 'running' || item.state === 'retrying') }
        }),
        removeImage: (path) => {
            const images = get().images.filter(image => image.path !== path)
            set({ images })
            localStorage.setItem(IMAGES_KEY, JSON.stringify(images))
        },
    }
})
