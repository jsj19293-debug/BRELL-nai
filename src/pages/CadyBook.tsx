import { useMemo, useRef, useState, type DragEvent } from 'react'
import { Pencil, Plus, Trash2, UserPlus } from 'lucide-react'
import { useCadybookStore, type CadyEntry, type CadyKind } from '@/stores/cadybook-store'
import { useCharacterPromptStore } from '@/stores/character-prompt-store'
import { splitCostumePrompt } from '@/lib/costume-prompt'
import { CadyEntryDialog } from '@/components/cadybook/CadyEntryDialog'
import { toast } from '@/components/ui/use-toast'

const fileToDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
    })

/** 캐디북: 캐릭터와 의상을 옷장처럼 모아 두고, 사진을 누르면 지금 프롬프트에 그대로 따라온다 */
export default function CadyBook() {
    const entries = useCadybookStore(s => s.entries)
    const removeEntry = useCadybookStore(s => s.removeEntry)
    const applyCharacter = useCadybookStore(s => s.applyCharacter)
    const applyOutfit = useCadybookStore(s => s.applyOutfit)
    const addEntry = useCadybookStore(s => s.addEntry)
    const lastCharacterName = useCadybookStore(s => s.lastCharacterName)
    const [kind, setKind] = useState<CadyKind>('character')
    const [query, setQuery] = useState('')
    const [dialog, setDialog] = useState<{ editId?: string; image?: string | null } | null>(null)
    const [armedDelete, setArmedDelete] = useState<string | null>(null)
    const fileRef = useRef<HTMLInputElement>(null)

    const shelves = useMemo(() => {
        const q = query.trim().toLowerCase()
        const list = entries.filter(e => e.kind === kind && (!q || e.name.toLowerCase().includes(q) || e.shelf.toLowerCase().includes(q) || e.prompt.toLowerCase().includes(q)))
        const map = new Map<string, CadyEntry[]>()
        for (const entry of list) {
            const key = entry.shelf || (kind === 'character' ? '캐릭터' : '의상')
            map.set(key, [...(map.get(key) || []), entry])
        }
        return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], 'ko'))
    }, [entries, kind, query])

    const apply = async (entry: CadyEntry) => {
        const message = entry.kind === 'character' ? await applyCharacter(entry.id) : applyOutfit(entry.id)
        toast({ title: message, variant: message.includes('먼저') || message.includes('없어요') ? 'destructive' : 'success' })
    }

    const saveCurrent = () => {
        const stage = useCharacterPromptStore.getState().characters
        const current = stage.find(c => c.enabled) || stage[0]
        if (!current) { toast({ title: '지금 켜져 있는 캐릭터가 없어요', variant: 'destructive' }); return }
        const parts = splitCostumePrompt(current.prompt)
        const name = current.name || '이름 없는 캐릭터'
        if (kind === 'character') {
            addEntry({ kind: 'character', name, shelf: '캐릭터', prompt: parts.characterPrompt, negative: current.negative || '', thumb: current.avatar })
            toast({ title: `지금 캐릭터 「${name}」을 캐디북에 넣었어요`, variant: 'success' })
        } else {
            if (!parts.costumePrompt.trim()) { toast({ title: '지금 캐릭터에 입혀 둔 의상이 없어요', variant: 'destructive' }); return }
            addEntry({ kind: 'outfit', name: `${name}의 의상`, shelf: '의상', prompt: parts.costumePrompt, negative: '' })
            toast({ title: `지금 의상을 캐디북에 넣었어요`, variant: 'success' })
        }
    }

    const onDrop = async (event: DragEvent) => {
        const file = Array.from(event.dataTransfer.files).find(f => f.type.startsWith('image/'))
        if (!file) return
        event.preventDefault()
        setDialog({ image: await fileToDataUrl(file) })
    }

    const pill = (active: boolean) => 'rounded-full px-4 py-1.5 text-sm font-medium ' + (active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted/60')

    return (
        <div className="flex h-full flex-col overflow-hidden" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { void onDrop(e) }}>
            <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-4 py-3">
                <h1 className="mr-2 text-lg font-bold">캐디북</h1>
                <button type="button" className={pill(kind === 'character')} onClick={() => setKind('character')}>캐릭터 {entries.filter(e => e.kind === 'character').length}</button>
                <button type="button" className={pill(kind === 'outfit')} onClick={() => setKind('outfit')}>의상 {entries.filter(e => e.kind === 'outfit').length}</button>
                <input className="ml-2 min-w-0 flex-1 rounded-md border border-border/60 bg-background px-3 py-1.5 text-sm outline-none focus:border-primary" placeholder="이름 · 옷장 칸 · 프롬프트 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
                <button type="button" onClick={saveCurrent} className="flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-sm hover:bg-muted/60"><UserPlus className="h-4 w-4" />{kind === 'character' ? '지금 캐릭터 저장' : '지금 의상 저장'}</button>
                <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground"><Plus className="h-4 w-4" />사진으로 추가</button>
                <input ref={fileRef} type="file" accept="image/*" hidden onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) setDialog({ image: await fileToDataUrl(file) }) }} />
            </div>
            <div className="border-b border-border/40 px-4 py-2 text-xs text-muted-foreground">
                {kind === 'character'
                    ? '사진을 누르면 그 캐릭터가 지금 프롬프트의 캐릭터 칸에 들어오고, 저장해 둔 레퍼런스도 같이 켜져요. 왼쪽 「이미지 생성」으로 바로 뽑으면 돼요.'
                    : `의상을 누르면 ${lastCharacterName ? `「${lastCharacterName}」` : '지금 켜져 있는 캐릭터'}에게 입혀요. 캐릭터 외형은 그대로 두고 의상만 바뀌어요.`}
                {' '}이미지를 오른쪽 클릭 → 「캐디북에 추가」로도 넣을 수 있어요.
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {shelves.length === 0 && (
                    <div className="flex h-full items-center justify-center text-center text-sm text-muted-foreground">
                        아직 비어 있어요.<br />「사진으로 추가」를 누르거나, 뽑은 이미지를 오른쪽 클릭해서 「캐디북에 추가」를 눌러 주세요.
                    </div>
                )}
                {shelves.map(([shelf, list]) => (
                    <section key={shelf} className="mb-6">
                        <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="h-3 w-1 rounded bg-primary" />{shelf}<span className="text-xs font-normal text-muted-foreground">{list.length}</span></h2>
                        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))' }}>
                            {list.map(entry => (
                                <div key={entry.id} className="group relative overflow-hidden rounded-xl border border-border/50 bg-card/60 transition hover:border-primary/60 hover:shadow-lg">
                                    <button type="button" className="block w-full text-left" title={entry.prompt} onClick={() => { void apply(entry) }}>
                                        <div className="flex aspect-[3/4] w-full items-center justify-center overflow-hidden bg-muted/30 text-xs text-muted-foreground">
                                            {entry.thumb ? <img src={entry.thumb} alt="" className="h-full w-full object-cover" loading="lazy" /> : '사진 없음'}
                                        </div>
                                        <div className="px-2 py-1.5">
                                            <div className="truncate text-sm font-medium">{entry.name}</div>
                                            <div className="truncate text-[11px] text-muted-foreground">{entry.kind === 'character' ? (entry.ref ? '캐릭터 + 레퍼런스' : '캐릭터') : '의상'}</div>
                                        </div>
                                    </button>
                                    <div className="absolute right-1 top-1 flex gap-1 opacity-0 transition group-hover:opacity-100">
                                        <button type="button" title="고치기" onClick={() => setDialog({ editId: entry.id })} className="rounded-md bg-black/60 p-1.5 text-white hover:bg-black/80"><Pencil className="h-3.5 w-3.5" /></button>
                                        <button type="button" title={armedDelete === entry.id ? '한 번 더 누르면 지워요' : '지우기'} onClick={() => { if (armedDelete === entry.id) { removeEntry(entry.id); setArmedDelete(null) } else { setArmedDelete(entry.id); window.setTimeout(() => setArmedDelete(current => (current === entry.id ? null : current)), 3000) } }} className={'rounded-md p-1.5 text-white ' + (armedDelete === entry.id ? 'bg-red-600' : 'bg-black/60 hover:bg-black/80')}><Trash2 className="h-3.5 w-3.5" /></button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </section>
                ))}
            </div>
            <CadyEntryDialog open={!!dialog} editId={dialog?.editId} image={dialog?.image} defaultKind={kind} onClose={() => setDialog(null)} />
        </div>
    )
}
