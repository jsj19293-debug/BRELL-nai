import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useCharacterStore } from '@/stores/character-store'
import { COSTUME_PROMPT_MARKER, splitCostumePrompt } from '@/lib/costume-prompt'

/** 캐디북: 캐릭터와 의상을 옷장처럼 모아 두는 책. 사진을 누르면 지금 프롬프트에 그대로 따라온다. */
export type CadyKind = 'character' | 'outfit'

export interface CadyEntry {
    id: string
    kind: CadyKind
    name: string
    /** 캐릭터면 외형 프롬프트, 의상이면 의상 프롬프트 */
    prompt: string
    /** 캐릭터 카드의 의상 프롬프트 (외형과 나눠 저장한다. 없으면 부를 때 지금 입은 의상을 그대로 둔다) */
    outfit?: string
    negative: string
    /** 카드에 보이는 작은 사진 (data URL) */
    thumb?: string
    /** 레퍼런스로 쓸 원본 사진 (data URL). 캐릭터를 부르면 이미지 참조에 같이 들어간다 */
    ref?: string
    /** 옷장 칸 이름 */
    shelf: string
    createdAt: number
}

interface CadyState {
    entries: CadyEntry[]
    /** 오른쪽 클릭 「캐디북에 추가」로 넘어온 사진 (추가 창이 열린다) */
    pendingImage: string | null
    /** 마지막으로 부른 캐릭터 이름 (의상을 누르면 이 캐릭터에 입힌다) */
    lastCharacterName: string | null
    setPendingImage: (image: string | null) => void
    addEntry: (data: Omit<CadyEntry, 'id' | 'createdAt'>) => string
    updateEntry: (id: string, data: Partial<CadyEntry>) => void
    removeEntry: (id: string) => void
    /** 캐릭터를 지금 프롬프트로 부른다: 캐릭터 칸 + 이미지 참조. 결과 설명을 돌려준다 */
    applyCharacter: (id: string) => Promise<string>
    /** 의상을 지금 캐릭터에 입힌다. 결과 설명을 돌려준다 */
    applyOutfit: (id: string) => string
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
const REF_PREFIX = '캐디북 · '

const joinCostume = (characterPrompt: string, costumePrompt: string) => {
    const cleanCharacter = characterPrompt.replace(/\s+$/g, '')
    const cleanCostume = costumePrompt.replace(/^\s+/g, '')
    if (!cleanCostume.trim()) return cleanCharacter
    return `${cleanCharacter}\n${COSTUME_PROMPT_MARKER}\n${cleanCostume}`
}

export const useCadybookStore = create<CadyState>()(
    persist(
        (set, get) => ({
            entries: [],
            pendingImage: null,
            lastCharacterName: null,
            setPendingImage: (image) => set({ pendingImage: image }),
            addEntry: (data) => {
                const id = newId()
                set(state => ({ entries: [...state.entries, { ...data, id, createdAt: Date.now() }] }))
                return id
            },
            updateEntry: (id, data) => set(state => ({ entries: state.entries.map(e => (e.id === id ? { ...e, ...data, id } : e)) })),
            removeEntry: (id) => set(state => ({ entries: state.entries.filter(e => e.id !== id) })),

            applyCharacter: async (id) => {
                const entry = get().entries.find(e => e.id === id && e.kind === 'character')
                if (!entry) return '캐릭터를 찾을 수 없어요'
                const stage = useCharacterPromptStore.getState()
                const existing = stage.characters.find(c => (c.name || '') === entry.name)
                const outfit = entry.outfit?.trim() ? entry.outfit : ''
                if (existing) {
                    // 같은 이름이 이미 있으면 외형 + 저장한 의상으로 바꾼다 (저장한 의상이 없으면 입혀 둔 의상은 그대로)
                    const { costumePrompt } = splitCostumePrompt(existing.prompt)
                    stage.updateCharacter(existing.id, {
                        prompt: joinCostume(entry.prompt, outfit || costumePrompt),
                        negative: entry.negative,
                        enabled: true,
                        avatar: entry.thumb || existing.avatar,
                        ...(outfit ? { costumeEnabled: true } : {}),
                    })
                } else {
                    stage.addCharacter({ name: entry.name, prompt: joinCostume(entry.prompt, outfit), negative: entry.negative, enabled: true, avatar: entry.thumb, ...(outfit ? { costumeEnabled: true } : {}) })
                }
                let refNote = ''
                if (entry.ref) {
                    const refName = REF_PREFIX + entry.name
                    const refs = useCharacterStore.getState()
                    const had = refs.characterImages.find(image => image.name === refName)
                    if (had) {
                        if (!had.enabled) refs.updateCharacterImage(had.id, { enabled: true })
                    } else {
                        await refs.addCharacterImage(entry.ref, refName)
                    }
                    refNote = ' · 레퍼런스도 같이 켰어요'
                }
                set({ lastCharacterName: entry.name })
                return `「${entry.name}」을 불러왔어요${outfit ? ' · 외형 + 의상' : ' · 외형'}${refNote}`
            },

            applyOutfit: (id) => {
                const entry = get().entries.find(e => e.id === id && e.kind === 'outfit')
                if (!entry) return '의상을 찾을 수 없어요'
                const stage = useCharacterPromptStore.getState()
                const last = get().lastCharacterName
                const target =
                    stage.characters.find(c => c.enabled && (c.name || '') === (last || '\u0000')) ||
                    stage.characters.find(c => c.enabled) ||
                    stage.characters[0]
                if (!target) return '먼저 캐릭터를 불러 주세요 (의상은 캐릭터에 입혀요)'
                const { characterPrompt } = splitCostumePrompt(target.prompt)
                stage.updateCharacter(target.id, { prompt: joinCostume(characterPrompt, entry.prompt), costumeEnabled: true })
                return `「${target.name || '캐릭터'}」에게 「${entry.name}」을 입혔어요`
            },
        }),
        {
            name: 'nightmare-cadybook',
            storage: createJSONStorage(() => indexedDBStorage),
            partialize: (state) => ({ entries: state.entries, lastCharacterName: state.lastCharacterName }) as CadyState,
        },
    ),
)

/** 큰 사진을 카드용 작은 사진으로 줄인다 */
export async function makeCadyThumb(dataUrl: string, size = 384): Promise<string> {
    return new Promise((resolve) => {
        const image = new Image()
        image.onload = () => {
            const scale = Math.min(1, size / Math.max(image.width, image.height))
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(1, Math.round(image.width * scale))
            canvas.height = Math.max(1, Math.round(image.height * scale))
            const context = canvas.getContext('2d')
            if (!context) { resolve(dataUrl); return }
            context.drawImage(image, 0, 0, canvas.width, canvas.height)
            resolve(canvas.toDataURL('image/jpeg', 0.85))
        }
        image.onerror = () => resolve(dataUrl)
        image.src = dataUrl
    })
}
