import { useEffect, useMemo, useRef, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { join } from '@tauri-apps/api/path'
import { ChevronDown, ChevronUp, FolderOpen, ImagePlus, LayoutGrid, Loader2, Minus, Play, Plus, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import { assetCharacterName } from '@/lib/character-asset-presets'
import { GRAND_MAX_COUNT, GRAND_ROOT_FOLDER, clampGrandCount, findGrandPreset } from '@/lib/grand-scene'
import { openFolder, resolveSceneBaseFolder } from '@/lib/rell-folders'
import { startReservationRun, stopReservationRun, useReservationRunner } from '@/services/scene-reservation-runner'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { useCharacterStore } from '@/stores/character-store'
import { useGenerationStore } from '@/stores/generation-store'
import { useSceneStore } from '@/stores/scene-store'

const STORAGE_KEY = 'nightmare.grandScene'

interface GrandSlot {
    id: string
    /** 레퍼런스를 쓸지 */
    useReference: boolean
    referenceIds: string[]
}

interface GrandSaved {
    presetId: string | null
    sceneIds: string[]
    slots: GrandSlot[]
    count: number
}

function loadSaved(): GrandSaved {
    try {
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<GrandSaved> | null
        return {
            presetId: typeof value?.presetId === 'string' ? value.presetId : null,
            sceneIds: Array.isArray(value?.sceneIds) ? value.sceneIds.filter(id => typeof id === 'string') : [],
            slots: Array.isArray(value?.slots)
                ? value.slots.filter(slot => slot && typeof slot.id === 'string').map(slot => ({
                    id: slot.id,
                    useReference: slot.useReference === true,
                    referenceIds: Array.isArray(slot.referenceIds) ? slot.referenceIds.filter(id => typeof id === 'string') : [],
                }))
                : [],
            count: clampGrandCount(value?.count ?? 1),
        }
    } catch {
        return { presetId: null, sceneIds: [], slots: [], count: 1 }
    }
}

const fileToDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
})

function StepTitle({ step, children }: { step: number; children: React.ReactNode }) {
    return (
        <h3 className="flex items-center gap-2 text-sm font-medium">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">{step}</span>
            {children}
        </h3>
    )
}

/** + 버튼: 누르면 아직 안 고른 항목 목록이 펼쳐지고, 하나를 누르면 추가된다. */
function AddPicker({ label, items, onPick, disabled }: {
    label: string
    items: { id: string; name: string }[]
    onPick: (id: string) => void
    disabled?: boolean
}) {
    const [open, setOpen] = useState(false)
    return (
        <div>
            <Button variant="outline" size="sm" className="h-8 w-full text-xs" disabled={disabled || items.length === 0} onClick={() => setOpen(value => !value)}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />{label}
            </Button>
            {open && items.length > 0 && (
                <div className="mt-1.5 max-h-48 overflow-y-auto rounded-lg border border-border/60 bg-background/80 p-1">
                    {items.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            className="block w-full truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60"
                            onClick={() => onPick(item.id)}
                        >
                            {item.name}
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}

/**
 * 대형 씬모드: 씬을 고르고 캐릭터를 순서대로 담으면, 1번 캐릭 → 2번 캐릭 → … 순서로 한 명씩 뽑는다.
 * 결과는 캐릭터마다 한 줄, 그 줄에 고른 씬이 옆으로 늘어선다.
 */
export default function GrandScene() {
    const characters = useCharacterPromptStore(state => state.characters)
    const references = useCharacterStore(state => state.characterImages)
    const presets = useSceneStore(state => state.presets)
    const sceneGenerating = useSceneStore(state => state.isGenerating)
    const streamingSceneId = useSceneStore(state => state.streamingSceneId)
    const mainGenerating = useGenerationStore(state => state.isGenerating)
    const runner = useReservationRunner()
    const fileInput = useRef<HTMLInputElement>(null)
    const addReferenceFor = useRef<string | null>(null)

    const sourcePresets = useMemo(() => presets.filter(preset => !preset.characterAsset), [presets])
    const [saved] = useState(loadSaved)
    const [presetId, setPresetId] = useState<string | null>(saved.presetId)
    const [sceneIds, setSceneIds] = useState<string[]>(saved.sceneIds)
    const [slots, setSlots] = useState<GrandSlot[]>(saved.slots)
    const [count, setCount] = useState(saved.count)
    const [preview, setPreview] = useState<string | null>(null)

    const source = sourcePresets.find(preset => preset.id === presetId) ?? sourcePresets[0] ?? null
    const sourceId = source?.id ?? null
    // 지워진 씬 · 캐릭터 · 레퍼런스는 빼고 쓴다.
    const pickedScenes = sceneIds.flatMap(id => source?.scenes.find(scene => scene.id === id) ?? [])
    const liveSlots = slots.flatMap(slot => {
        const index = characters.findIndex(character => character.id === slot.id)
        if (index < 0) return []
        return [{
            ...slot,
            name: assetCharacterName(characters[index].name, index),
            referenceIds: slot.referenceIds.filter(id => references.some(image => image.id === id)),
        }]
    })

    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({ presetId: sourceId, sceneIds, slots, count }))
        } catch { /* 저장 못 해도 화면은 그대로 쓴다 */ }
    }, [sourceId, sceneIds, slots, count])

    const busy = runner.running || sceneGenerating || mainGenerating
    const total = pickedScenes.length * liveSlots.length * count
    const patchSlot = (id: string, patch: Partial<GrandSlot>) =>
        setSlots(current => current.map(slot => slot.id === id ? { ...slot, ...patch } : slot))
    const moveSlot = (index: number, delta: number) => setSlots(current => {
        const target = index + delta
        if (target < 0 || target >= current.length) return current
        const next = [...current]
        const [item] = next.splice(index, 1)
        next.splice(target, 0, item)
        return next
    })

    const handleStart = async () => {
        if (!sourceId || total === 0 || busy) return
        try {
            const result = useSceneStore.getState().createGrandScenes({
                presetId: sourceId,
                sceneIds: pickedScenes.map(scene => scene.id),
                characters: liveSlots.map(slot => ({ id: slot.id, name: slot.name, referenceIds: slot.useReference ? slot.referenceIds : [] })),
                count,
                sceneBasePath: await resolveSceneBaseFolder(),
            })
            if (startReservationRun(result.presetIds)) {
                toast({ title: '대형 씬모드를 시작합니다', description: `캐릭터 ${result.presetIds.length}명 · 이미지 ${result.images}장을 순서대로 뽑습니다.` })
            }
        } catch (error) {
            console.error('Failed to start the grand scene run:', error)
            toast({ title: '시작하지 못했어요', description: String(error), variant: 'destructive' })
        }
    }

    const handleAddReference = async (files: File[]) => {
        const slotId = addReferenceFor.current
        addReferenceFor.current = null
        if (!slotId) return
        const added: string[] = []
        for (const file of files) {
            if (!file.type.startsWith('image/')) continue
            try {
                const before = new Set(useCharacterStore.getState().characterImages.map(image => image.id))
                await useCharacterStore.getState().addCharacterImage(await fileToDataUrl(file), file.name.replace(/\.[^.]+$/, ''))
                const created = useCharacterStore.getState().characterImages.find(image => !before.has(image.id))
                if (!created) continue
                // 여기서 넣은 레퍼런스는 메인 · 씬 모드의 평소 생성에 끼어들지 않게 꺼 둔다 (이 탭에서는 체크한 것만 쓴다).
                useCharacterStore.getState().updateCharacterImage(created.id, { enabled: false })
                added.push(created.id)
            } catch (error) {
                toast({ title: '레퍼런스를 넣지 못했어요', description: `${file.name}: ${String(error)}`, variant: 'destructive' })
            }
        }
        if (added.length > 0) {
            setSlots(current => current.map(slot => slot.id === slotId
                ? { ...slot, useReference: true, referenceIds: [...slot.referenceIds, ...added] }
                : slot))
        }
    }

    const openGrandFolder = async () => {
        try {
            await openFolder(await join(await resolveSceneBaseFolder(), GRAND_ROOT_FOLDER))
        } catch (error) {
            toast({ title: '폴더를 열지 못했어요', description: `아직 뽑은 그림이 없으면 폴더가 없습니다. ${String(error)}`, variant: 'destructive' })
        }
    }

    return (
        <div className="flex h-full min-h-0 gap-3 p-3">
            {/* 왼쪽: 고르기 */}
            <aside className="flex w-[24rem] shrink-0 flex-col rounded-2xl border border-border/60 bg-card/40">
                <div className="border-b border-border/40 px-4 py-3">
                    <h1 className="flex items-center gap-2 text-sm font-semibold">
                        <LayoutGrid className="h-4 w-4 text-muted-foreground" />
                        대형 씬모드
                    </h1>
                    <p className="mt-0.5 text-xs text-muted-foreground">고른 씬을 캐릭터 순서대로 한 명씩 뽑습니다. 그림 한 장에는 캐릭터 한 명입니다.</p>
                </div>

                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
                    <section className="grid gap-2">
                        <StepTitle step={1}>씬</StepTitle>
                        <Select
                            value={sourceId ?? ''}
                            onValueChange={value => { setPresetId(value); setSceneIds([]) }}
                            disabled={busy || sourcePresets.length === 0}
                        >
                            <SelectTrigger className="h-9 text-sm"><SelectValue placeholder="작품 고르기" /></SelectTrigger>
                            <SelectContent>
                                {sourcePresets.map(preset => (
                                    <SelectItem key={preset.id} value={preset.id}>
                                        {preset.id === 'scene-default' ? '기본' : preset.name} (씬 {preset.scenes.length}개)
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {pickedScenes.map((scene, index) => (
                            <div key={scene.id} className="flex items-center gap-2 rounded-lg border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm">
                                <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-primary">{index + 1}</span>
                                <span className="min-w-0 flex-1 truncate">{scene.name}</span>
                                <button type="button" disabled={busy} className="text-muted-foreground hover:text-foreground" aria-label="빼기" onClick={() => setSceneIds(current => current.filter(id => id !== scene.id))}>
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        ))}
                        <AddPicker
                            label="씬 추가"
                            disabled={busy}
                            items={(source?.scenes ?? []).filter(scene => !sceneIds.includes(scene.id)).map(scene => ({ id: scene.id, name: scene.name }))}
                            onPick={id => setSceneIds(current => [...current.filter(item => source?.scenes.some(scene => scene.id === item)), id])}
                        />
                    </section>

                    <section className="grid gap-2">
                        <StepTitle step={2}>캐릭터 (뽑는 순서)</StepTitle>
                        {characters.length === 0 && <p className="text-xs text-muted-foreground">캐릭터 창에 캐릭터가 없습니다.</p>}
                        {liveSlots.map((slot, index) => (
                            <div key={slot.id} className="rounded-lg border border-border/60 p-2.5">
                                <div className="flex items-center gap-2">
                                    <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-primary">{index + 1}</span>
                                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{slot.name}</span>
                                    <button type="button" disabled={busy || index === 0} className="text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label="위로" onClick={() => moveSlot(slots.findIndex(item => item.id === slot.id), -1)}>
                                        <ChevronUp className="h-4 w-4" />
                                    </button>
                                    <button type="button" disabled={busy || index === liveSlots.length - 1} className="text-muted-foreground hover:text-foreground disabled:opacity-30" aria-label="아래로" onClick={() => moveSlot(slots.findIndex(item => item.id === slot.id), 1)}>
                                        <ChevronDown className="h-4 w-4" />
                                    </button>
                                    <button type="button" disabled={busy} className="text-muted-foreground hover:text-foreground" aria-label="빼기" onClick={() => setSlots(current => current.filter(item => item.id !== slot.id))}>
                                        <X className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                                <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs">
                                    <input
                                        type="checkbox"
                                        className="h-4 w-4 accent-primary"
                                        checked={slot.useReference}
                                        disabled={busy}
                                        onChange={event => patchSlot(slot.id, { useReference: event.target.checked })}
                                    />
                                    레퍼런스 쓰기
                                    {slot.useReference && (
                                        <span className={cn('ml-auto', slot.referenceIds.length === 0 ? 'text-amber-500' : 'text-muted-foreground')}>
                                            {slot.referenceIds.length === 0 ? '고른 레퍼런스가 없어서 레퍼런스 없이 뽑아요' : `${slot.referenceIds.length}장 넣음`}
                                        </span>
                                    )}
                                </label>
                                {slot.useReference && (
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                        {references.map((image, imageIndex) => {
                                            const checked = slot.referenceIds.includes(image.id)
                                            const thumb = image.thumbnail || (image.base64?.startsWith('data:') ? image.base64 : '')
                                            return (
                                                <button
                                                    key={image.id}
                                                    type="button"
                                                    aria-pressed={checked}
                                                    disabled={busy}
                                                    title={image.name || `${imageIndex + 1}`}
                                                    onClick={() => patchSlot(slot.id, { referenceIds: checked ? slot.referenceIds.filter(id => id !== image.id) : [...slot.referenceIds, image.id] })}
                                                    className={cn('relative h-12 w-12 overflow-hidden rounded-md border-2 bg-muted/40 text-[10px] text-muted-foreground transition-colors', checked ? 'border-primary' : 'border-transparent opacity-60 hover:opacity-100')}
                                                >
                                                    {thumb
                                                        ? <img src={thumb} alt="" className="h-full w-full object-cover" />
                                                        : <span className="flex h-full w-full items-center justify-center px-0.5 text-center">{image.name || imageIndex + 1}</span>}
                                                </button>
                                            )
                                        })}
                                        <button
                                            type="button"
                                            disabled={busy}
                                            title="새 레퍼런스 그림 넣기"
                                            className="grid h-12 w-12 place-items-center rounded-md border border-dashed border-border/70 text-muted-foreground hover:border-primary hover:text-primary"
                                            onClick={() => { addReferenceFor.current = slot.id; fileInput.current?.click() }}
                                        >
                                            <ImagePlus className="h-4 w-4" />
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                        <AddPicker
                            label="캐릭터 추가"
                            disabled={busy}
                            items={characters
                                .map((character, index) => ({ id: character.id, name: assetCharacterName(character.name, index) }))
                                .filter(character => !liveSlots.some(slot => slot.id === character.id))}
                            onPick={id => setSlots(current => [...current.filter(slot => slot.id !== id), { id, useReference: false, referenceIds: [] }])}
                        />
                        <input
                            ref={fileInput}
                            type="file"
                            accept="image/*"
                            multiple
                            className="hidden"
                            onChange={event => {
                                const files = [...(event.target.files ?? [])]
                                event.target.value = ''
                                void handleAddReference(files)
                            }}
                        />
                    </section>

                    <section className="grid gap-2">
                        <StepTitle step={3}>씬마다 캐릭터마다 뽑을 장수</StepTitle>
                        <div className="flex items-center gap-2">
                            <Button variant="secondary" size="icon" className="h-8 w-8 rounded-lg" disabled={busy || count <= 1} onClick={() => setCount(value => clampGrandCount(value - 1))}>
                                <Minus className="h-3.5 w-3.5" />
                            </Button>
                            <span className="w-12 rounded-full bg-muted py-1 text-center text-sm font-bold tabular-nums">{count}</span>
                            <Button variant="secondary" size="icon" className="h-8 w-8 rounded-lg" disabled={busy || count >= GRAND_MAX_COUNT} onClick={() => setCount(value => clampGrandCount(value + 1))}>
                                <Plus className="h-3.5 w-3.5" />
                            </Button>
                            <span className="text-xs text-muted-foreground">장 (최대 {GRAND_MAX_COUNT})</span>
                        </div>
                    </section>
                </div>

                <div className="border-t border-border/40 p-4">
                    <p className="mb-2 text-xs text-muted-foreground">
                        {total > 0
                            ? `씬 ${pickedScenes.length}개 × 캐릭터 ${liveSlots.length}명 × ${count}장 = 이미지 ${total.toLocaleString()}장`
                            : '씬과 캐릭터를 하나 이상 고르세요.'}
                    </p>
                    {runner.running ? (
                        <Button variant="destructive" className="w-full" onClick={stopReservationRun}>
                            <Square className="mr-2 h-4 w-4" />
                            중지 ({runner.finished} / {runner.queue.length} 캐릭터)
                        </Button>
                    ) : (
                        <Button className="w-full" onClick={() => void handleStart()} disabled={total === 0 || busy}>
                            <Play className="mr-2 h-4 w-4" />
                            {busy ? '다른 생성이 진행 중' : '순서대로 뽑기'}
                        </Button>
                    )}
                    <p className="mt-2 text-[11px] text-muted-foreground">다시 누르면 이미 뽑은 그림은 그대로 두고 더 뽑습니다. 모델 · 크기 · 시드 같은 설정은 메인의 지금 설정을 따릅니다.</p>
                </div>
            </aside>

            {/* 오른쪽: 캐릭터마다 한 줄, 씬이 옆으로 */}
            <section className="flex min-w-0 flex-1 flex-col rounded-2xl border border-border/60 bg-card/40">
                <div className="flex items-center justify-between gap-2 border-b border-border/40 px-4 py-2.5">
                    <h2 className="text-sm font-medium">결과 (캐릭터마다 한 줄)</h2>
                    <Button variant="outline" size="sm" className="h-8" onClick={() => void openGrandFolder()}>
                        <FolderOpen className="mr-1.5 h-3.5 w-3.5" />대형씬 폴더 열기
                    </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-3">
                    {(liveSlots.length === 0 || pickedScenes.length === 0) && (
                        <div className="grid h-full place-items-center text-sm text-muted-foreground">왼쪽에서 씬과 캐릭터를 고르면 여기에 줄이 생깁니다.</div>
                    )}
                    {pickedScenes.length > 0 && liveSlots.map((slot, index) => {
                        const preset = sourceId ? findGrandPreset(presets, slot.id, sourceId) : undefined
                        const rowRunning = runner.running && !!preset && runner.currentId === preset.id
                        return (
                            <div key={slot.id} className="mb-4">
                                <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold">
                                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-[11px] text-primary">{index + 1}</span>
                                    {slot.name}
                                    {slot.useReference && slot.referenceIds.length > 0 && <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">레퍼 {slot.referenceIds.length}</span>}
                                    {rowRunning && <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />}
                                </div>
                                <div className="flex gap-2 overflow-x-auto pb-2">
                                    {pickedScenes.map(scene => {
                                        const mine = preset?.scenes.find(item => item.sourceSceneId === scene.id)
                                        const images = mine?.images ?? []
                                        const drawing = rowRunning && !!mine && streamingSceneId === mine.id
                                        return (
                                            <div key={scene.id} className="w-44 shrink-0 rounded-xl border border-border/50 bg-background/40 p-2">
                                                <div className="mb-1.5 flex items-center gap-1 text-xs">
                                                    <span className="min-w-0 flex-1 truncate font-medium" title={scene.name}>{scene.name}</span>
                                                    {drawing && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />}
                                                    {!!mine && mine.queueCount > 0 && <span className="shrink-0 rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white tabular-nums">{mine.queueCount}</span>}
                                                    <span className="shrink-0 tabular-nums text-muted-foreground">{images.length}장</span>
                                                </div>
                                                {images.length === 0 ? (
                                                    <div className="grid aspect-[2/3] place-items-center rounded-lg bg-muted/30 text-[11px] text-muted-foreground">아직 없음</div>
                                                ) : (
                                                    <>
                                                        <button type="button" className="block aspect-[2/3] w-full overflow-hidden rounded-lg" onClick={() => setPreview(images[0].url)}>
                                                            <img src={convertFileSrc(images[0].url)} alt="" loading="lazy" className="h-full w-full object-cover" />
                                                        </button>
                                                        {images.length > 1 && (
                                                            <div className="mt-1.5 flex gap-1 overflow-x-auto">
                                                                {images.slice(1).map(image => (
                                                                    <button key={image.id} type="button" className="h-14 w-10 shrink-0 overflow-hidden rounded" onClick={() => setPreview(image.url)}>
                                                                        <img src={convertFileSrc(image.url)} alt="" loading="lazy" className="h-full w-full object-cover" />
                                                                    </button>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        )
                    })}
                </div>
            </section>

            {preview && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" onClick={() => setPreview(null)}>
                    <img src={convertFileSrc(preview)} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
                </div>
            )}
        </div>
    )
}
