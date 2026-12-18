import { useEffect, useRef, useState } from 'react'
import { useCadybookStore, makeCadyThumb, type CadyKind } from '@/stores/cadybook-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { splitCostumePrompt } from '@/lib/costume-prompt'
import { parseMetadataFromBase64 } from '@/lib/metadata-parser'
import { toast } from '@/components/ui/use-toast'

interface Props {
    open: boolean
    onClose: () => void
    /** 고칠 항목 (없으면 새로 추가) */
    editId?: string
    /** 새로 추가할 때 같이 넣을 사진 (data URL) */
    image?: string | null
    defaultKind?: CadyKind
}

const fileToDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
    })

const field = 'w-full rounded-md border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary'

export function CadyEntryDialog({ open, onClose, editId, image, defaultKind = 'character' }: Props) {
    const entries = useCadybookStore(s => s.entries)
    const addEntry = useCadybookStore(s => s.addEntry)
    const updateEntry = useCadybookStore(s => s.updateEntry)
    const [kind, setKind] = useState<CadyKind>(defaultKind)
    const [name, setName] = useState('')
    const [shelf, setShelf] = useState('')
    const [prompt, setPrompt] = useState('')
    const [outfit, setOutfit] = useState('')
    const [negative, setNegative] = useState('')
    const [photo, setPhoto] = useState<string | null>(null)
    const [keepRef, setKeepRef] = useState(true)
    const [busy, setBusy] = useState(false)
    const fileRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        let cancelled = false
        const cleanup = () => { cancelled = true }
        if (!open) return cleanup
        const editing = editId ? useCadybookStore.getState().entries.find(e => e.id === editId) : undefined
        if (editing) {
            setKind(editing.kind); setName(editing.name); setShelf(editing.shelf); setPrompt(editing.prompt); setOutfit(editing.outfit || '')
            setNegative(editing.negative); setPhoto(editing.ref || editing.thumb || null); setKeepRef(!!editing.ref)
            return cleanup
        }
        setKind('character'); setName(''); setShelf(''); setNegative(''); setPhoto(image || null); setKeepRef(true)
        // 사진에 적힌 캐릭터 프롬프트를 외형 / 의상으로 나눠 넣는다 → 없으면 지금 켜져 있는 캐릭터
        const stage = useCharacterPromptStore.getState().characters
        const current = stage.find(c => c.enabled) || stage[0]
        const fromStage = current ? splitCostumePrompt(current.prompt) : { characterPrompt: '', costumePrompt: '' }
        setPrompt(fromStage.characterPrompt); setOutfit(fromStage.costumePrompt)
        if (current) { setName(current.name || ''); setNegative(current.negative || '') }
        if (image) {
            parseMetadataFromBase64(image).then(metadata => {
                const caption = metadata?.v4_prompt?.caption?.char_captions?.[0]?.char_caption
                if (cancelled || !caption) return
                const parts = splitCostumePrompt(caption)
                setPrompt(parts.characterPrompt); setOutfit(parts.costumePrompt)
            }).catch(() => undefined)
        }
        return cleanup
    }, [open, editId, image, defaultKind])

    if (!open) return null
    const shelves = Array.from(new Set(entries.map(e => e.shelf).filter(Boolean)))

    const pick = async (files: FileList | null) => {
        const file = files?.[0]
        if (!file) return
        setPhoto(await fileToDataUrl(file))
    }

    const save = async () => {
        if (!name.trim()) { toast({ title: '이름을 적어 주세요', variant: 'destructive' }); return }
        setBusy(true)
        try {
            const thumb = photo ? await makeCadyThumb(photo) : undefined
            const data = {
                kind,
                name: name.trim(),
                shelf: shelf.trim() || (kind === 'character' ? '캐릭터' : '의상'),
                prompt: prompt.trim(),
                outfit: kind === 'character' ? outfit.trim() : undefined,
                negative: kind === 'character' ? negative.trim() : '',
                thumb,
                ref: kind === 'character' && keepRef && photo ? photo : undefined,
            }
            if (editId) updateEntry(editId, data)
            else addEntry(data)
            toast({ title: editId ? '고쳤어요' : `캐디북에 「${data.name}」을 넣었어요`, variant: 'success' })
            onClose()
        } finally {
            setBusy(false)
        }
    }

    return (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
            <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-border/60 bg-card p-5 shadow-2xl">
                <div className="mb-4 flex items-center gap-2">
                    <h2 className="flex-1 text-base font-semibold">{editId ? '캐디북 고치기' : '캐디북에 추가'}</h2>
                </div>
                <div className="flex gap-4">
                    <div className="w-44 shrink-0">
                        <button type="button" onClick={() => fileRef.current?.click()} className="flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-xl border border-dashed border-border/70 bg-muted/30 text-xs text-muted-foreground">
                            {photo ? <img src={photo} alt="" className="h-full w-full object-cover" /> : '사진 고르기'}
                        </button>
                        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { void pick(e.target.files); e.target.value = '' }} />
                        {kind === 'character' && (
                            <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                                <input type="checkbox" checked={keepRef} onChange={(e) => setKeepRef(e.target.checked)} />
                                이 사진을 레퍼런스로도 저장
                            </label>
                        )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-3">
                        <div className="flex gap-2">
                            <input className={field} placeholder={kind === 'character' ? '캐릭터 이름' : '의상 이름'} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
                            <input className={field + ' max-w-[11rem]'} placeholder="옷장 칸 (예: 3아카)" value={shelf} onChange={(e) => setShelf(e.target.value)} list="cady-shelves" />
                            <datalist id="cady-shelves">{shelves.map(s => <option key={s} value={s} />)}</datalist>
                        </div>
                        <div className="text-xs font-medium text-muted-foreground">{kind === 'character' ? '외형' : '의상'}</div>
                        <textarea className={field + ' h-28 resize-y font-mono text-xs'} placeholder={kind === 'character' ? '외형 프롬프트 (머리 · 눈 · 체형 …)' : '의상 프롬프트 (옷 · 신발 · 장신구 …)'} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
                        {kind === 'character' && (
                            <>
                                <div className="text-xs font-medium text-muted-foreground">의상</div>
                                <textarea className={field + ' h-28 resize-y font-mono text-xs'} placeholder="의상 프롬프트 (옷 · 신발 · 장신구 …) · 비워 두면 부를 때 지금 입은 의상을 그대로 둬요" value={outfit} onChange={(e) => setOutfit(e.target.value)} />
                            </>
                        )}
                        {kind === 'character' && (
                            <textarea className={field + ' h-16 resize-y font-mono text-xs'} placeholder="캐릭터 네거티브 (없으면 비워 두기)" value={negative} onChange={(e) => setNegative(e.target.value)} />
                        )}
                    </div>
                </div>
                <div className="mt-5 flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm text-muted-foreground hover:bg-muted/60">취소</button>
                    <button type="button" disabled={busy} onClick={() => { void save() }} className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy ? '저장 중…' : '저장'}</button>
                </div>
            </div>
        </div>
    )
}

/** 오른쪽 클릭 「캐디북에 추가」로 넘어온 사진을 받아 추가 창을 띄운다 (어느 탭에서든) */
export function CadyAddHost() {
    const pendingImage = useCadybookStore(s => s.pendingImage)
    const setPendingImage = useCadybookStore(s => s.setPendingImage)
    return <CadyEntryDialog open={!!pendingImage} image={pendingImage} onClose={() => setPendingImage(null)} />
}
