import { useEffect, useRef, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { FolderOpen, ImagePlus, Loader2, Pencil, RefreshCw, RotateCcw, Sparkles, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import Counter from '@/components/ui/counter'
import { toast } from '@/components/ui/use-toast'
import { cn } from '@/lib/utils'
import { GPT_MAX_REFS, GPT_MODELS, GPT_MODES, GPT_QUALITIES, GPT_SIZES, type GptImageRef } from '@/lib/gpt-image'
import { useGptImageStore, type GptJob } from '@/stores/gpt-image-store'

const MAX_SIDE = 2048

/** 참고 그림을 PNG로 다시 그려 보낸다: 2048px를 넘으면 줄이고, 메타데이터는 남지 않는다. */
async function fileToRef(file: File): Promise<GptImageRef | null> {
    if (!file.type.startsWith('image/')) return null
    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
    })
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const element = new Image()
        element.onload = () => resolve(element)
        element.onerror = () => reject(new Error('그림을 읽지 못했어요'))
        element.src = dataUrl
    })
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = canvas.toDataURL('image/png')
    canvas.width = 0
    canvas.height = 0
    image.src = ''
    return { b64: png.slice(png.indexOf(',') + 1), mime: 'image/png', name: file.name }
}

async function filesToRefs(files: Iterable<File>) {
    const refs: GptImageRef[] = []
    for (const file of files) {
        try {
            const ref = await fileToRef(file)
            if (ref) refs.push(ref)
        } catch {
            toast({ title: '그림을 읽지 못했어요', description: file.name, variant: 'destructive' })
        }
    }
    return refs
}

function Seg<T extends string>({ value, options, onChange }: {
    value: string
    options: readonly { value: T, label: string }[]
    onChange: (value: T) => void
}) {
    return (
        <div className="flex gap-1 rounded-lg bg-muted/40 p-1">
            {options.map(option => (
                <button
                    key={option.value}
                    type="button"
                    onClick={() => onChange(option.value)}
                    className={cn(
                        'h-7 flex-1 rounded-md px-2 text-xs font-medium transition-colors',
                        value === option.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                    )}
                >
                    {option.label}
                </button>
            ))}
        </div>
    )
}

function Row({ label, children }: { label: string, children: React.ReactNode }) {
    return (
        <div className="grid grid-cols-[56px_1fr] items-center gap-2">
            <span className="text-xs text-muted-foreground">{label}</span>
            {children}
        </div>
    )
}

function JobRow({ job }: { job: GptJob }) {
    const cancel = useGptImageStore(state => state.cancel)
    const retry = useGptImageStore(state => state.retry)
    const [, tick] = useState(0)
    const live = job.state === 'running' || job.state === 'retrying'
    useEffect(() => {
        if (!live) return
        const timer = window.setInterval(() => tick(value => value + 1), 1000)
        return () => window.clearInterval(timer)
    }, [live])
    const seconds = Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000)
    const stateLabel = job.state === 'running'
        ? `그리는 중 · ${seconds}초${job.attempt > 1 ? ` · ${job.attempt}번째` : ''}`
        : job.state === 'retrying'
            ? `${Math.max(0, Math.round(((job.retryAt ?? Date.now()) - Date.now()) / 1000))}초 뒤 다시 시도 (${job.attempt}/6)`
            : job.state === 'done' ? `완료 · ${seconds}초`
                : job.state === 'cancelled' ? '취소함' : '실패'
    return (
        <div className="rounded-lg border border-border/50 bg-card/40 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
                {live && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />}
                <span className={cn('shrink-0 font-medium', job.state === 'failed' && 'text-destructive', job.state === 'done' && 'text-emerald-500')}>{stateLabel}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{job.prompt}</span>
                {live && (
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => cancel(job.id)}>취소</Button>
                )}
                {(job.state === 'failed' || job.state === 'cancelled') && (
                    <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => retry(job.id)}>
                        <RotateCcw className="mr-1 h-3 w-3" />다시
                    </Button>
                )}
            </div>
            {job.error && job.state !== 'done' && <p className="mt-1 text-[11px] text-destructive/90">{job.error}</p>}
        </div>
    )
}

/** GPT 이미지: Codex에 로그인해 둔 ChatGPT 계정으로 그림을 만든다 (Atelier 0.3.0에서 옮김). */
export default function GptImage() {
    const store = useGptImageStore()
    const fileInput = useRef<HTMLInputElement>(null)
    const editInput = useRef<HTMLInputElement>(null)
    const running = store.jobs.filter(job => job.state === 'running' || job.state === 'retrying').length
    const hasFinished = store.jobs.some(job => job.state !== 'running' && job.state !== 'retrying')

    useEffect(() => {
        void useGptImageStore.getState().checkStatus()
    }, [])

    // 이 화면에서 붙여넣은 그림은 참고 그림으로 넣는다.
    useEffect(() => {
        const onPaste = (event: ClipboardEvent) => {
            const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'))
            if (files.length === 0) return
            event.preventDefault()
            void filesToRefs(files).then(refs => useGptImageStore.getState().addRefs(refs))
        }
        window.addEventListener('paste', onPaste)
        return () => window.removeEventListener('paste', onPaste)
    }, [])

    const status = store.status
    return (
        <div className="flex h-full min-h-0 gap-3 p-3">
            {/* 왼쪽: 입력 */}
            <div
                className="flex w-[380px] shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-border/50 bg-card/40 p-4"
                onDragOver={event => event.preventDefault()}
                onDrop={event => {
                    event.preventDefault()
                    void filesToRefs(event.dataTransfer.files).then(store.addRefs)
                }}
            >
                <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-primary" />
                    <h2 className="text-sm font-semibold">GPT 이미지</h2>
                    <button
                        type="button"
                        className="ml-auto text-muted-foreground hover:text-foreground"
                        title="로그인 상태 다시 확인"
                        onClick={() => void store.checkStatus()}
                    >
                        <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                </div>
                <div className={cn(
                    'rounded-lg border px-3 py-2 text-xs',
                    status?.ready ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300',
                )}>
                    {status === null
                        ? 'ChatGPT 로그인 확인 중…'
                        : status.ready
                            ? `ChatGPT 연결됨${status.email ? ` · ${status.email}` : ''}${status.plan ? ` · ${status.plan}` : ''}`
                            : (status.reason || 'ChatGPT 로그인을 찾지 못했어요.')}
                    {status && !status.ready && (
                        <p className="mt-1 text-[11px] opacity-80">이 PC에 Codex를 깔고 명령 창에서 codex login으로 ChatGPT에 로그인해 두면 연결돼요.</p>
                    )}
                </div>

                <Textarea
                    value={store.prompt}
                    onChange={event => store.setForm({ prompt: event.target.value })}
                    placeholder={'무엇을 그릴지 적어 주세요. 그림 속에 넣을 글자는 "따옴표" 안에 적으면 그대로 써 줘요.'}
                    className="min-h-[180px] flex-1 resize-none text-sm"
                    onKeyDown={event => {
                        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') void store.generate()
                    }}
                />

                {/* 고칠 그림 */}
                <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                        <span>고칠 그림 (선택)</span>
                        {store.edit && <button type="button" className="hover:text-foreground" onClick={() => store.setEdit(null)}>빼기</button>}
                    </div>
                    {store.edit ? (
                        <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-2">
                            <img data-no-blur src={`data:${store.edit.mime};base64,${store.edit.b64}`} alt="" className="h-14 w-14 rounded-md object-cover" />
                            <div className="min-w-0 text-xs">
                                <p className="truncate font-medium">{store.edit.name}</p>
                                <p className="text-muted-foreground">이 그림을 프롬프트대로 고쳐요. 적지 않은 부분은 그대로 둬요.</p>
                            </div>
                        </div>
                    ) : (
                        <Button variant="outline" size="sm" className="h-8 w-full text-xs" onClick={() => editInput.current?.click()}>
                            <Pencil className="mr-1.5 h-3.5 w-3.5" />고칠 그림 고르기
                        </Button>
                    )}
                    <input
                        ref={editInput}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={event => {
                            const file = event.target.files?.[0]
                            event.target.value = ''
                            if (file) void filesToRefs([file]).then(refs => refs[0] && store.setEdit(refs[0]))
                        }}
                    />
                </div>

                {/* 참고 그림 */}
                <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                        <span>참고 그림 {store.refs.length}/{GPT_MAX_REFS}</span>
                        {store.refs.length > 0 && <button type="button" className="hover:text-foreground" onClick={store.clearRefs}>모두 빼기</button>}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {store.refs.map(ref => (
                            <div key={ref.key} className="group relative h-14 w-14 overflow-hidden rounded-md border border-border/60">
                                <img data-no-blur src={`data:${ref.mime};base64,${ref.b64}`} alt={ref.name} title={ref.name} className="h-full w-full object-cover" />
                                <button
                                    type="button"
                                    className="absolute right-0.5 top-0.5 hidden rounded bg-black/70 p-0.5 text-white group-hover:block"
                                    onClick={() => store.removeRef(ref.key)}
                                    aria-label="빼기"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </div>
                        ))}
                        {store.refs.length < GPT_MAX_REFS && (
                            <button
                                type="button"
                                className="grid h-14 w-14 place-items-center rounded-md border border-dashed border-border/70 text-muted-foreground hover:border-primary hover:text-primary"
                                title="그림 고르기 · 끌어다 놓기 · 붙여넣기(Ctrl+V)"
                                onClick={() => fileInput.current?.click()}
                            >
                                <ImagePlus className="h-4 w-4" />
                            </button>
                        )}
                    </div>
                    <input
                        ref={fileInput}
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={event => {
                            const files = [...(event.target.files ?? [])]
                            event.target.value = ''
                            void filesToRefs(files).then(store.addRefs)
                        }}
                    />
                </div>

                <div className="space-y-2">
                    <Row label="크기"><Seg value={store.size} options={GPT_SIZES} onChange={size => store.setForm({ size })} /></Row>
                    <Row label="품질"><Seg value={store.quality} options={GPT_QUALITIES} onChange={quality => store.setForm({ quality })} /></Row>
                    <Row label="프롬프트"><Seg value={store.mode} options={GPT_MODES} onChange={mode => store.setForm({ mode })} /></Row>
                    <Row label="모델">
                        <Select value={store.model} onValueChange={model => store.setForm({ model })}>
                            <SelectTrigger className="h-8 rounded-lg text-xs"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                {GPT_MODELS.map(model => <SelectItem key={model} value={model}>{model}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </Row>
                </div>

                <div className="flex gap-2">
                    <Button variant="generate" size="lg" className="h-11 flex-1 rounded-xl text-sm font-semibold" onClick={() => void store.generate()}>
                        <Sparkles className="mr-2 h-4 w-4" />
                        {store.edit ? '고치기' : '생성'}{running > 0 ? ` (진행 ${running})` : ''}
                    </Button>
                    <Counter value={store.count} onChange={count => store.setForm({ count })} min={1} max={100} fontSize={15} />
                </div>
            </div>

            {/* 오른쪽: 작업과 결과 */}
            <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-hidden">
                {store.jobs.length > 0 && (
                    <div className="max-h-[38%] shrink-0 overflow-y-auto rounded-xl border border-border/50 bg-card/30 p-3">
                        <div className="mb-2 flex items-center justify-between text-xs">
                            <span className="font-medium">작업 {store.jobs.length}개</span>
                            {hasFinished && <button type="button" className="text-muted-foreground hover:text-foreground" onClick={store.clearFinished}>끝난 것 지우기</button>}
                        </div>
                        <div className="space-y-1.5">
                            {[...store.jobs].reverse().map(job => <JobRow key={job.id} job={job} />)}
                        </div>
                    </div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border/50 bg-card/30 p-3">
                    {store.images.length === 0 ? (
                        <div className="grid h-full place-items-center text-sm text-muted-foreground">만든 그림이 여기에 쌓여요.</div>
                    ) : (
                        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                            {store.images.map(image => (
                                <div key={image.path} className="group relative overflow-hidden rounded-lg border border-border/50 bg-black/20">
                                    <img src={convertFileSrc(image.path)} alt="" loading="lazy" className="aspect-square w-full object-contain" title={image.prompt} />
                                    <div className="absolute inset-x-0 bottom-0 hidden items-center justify-end gap-1 bg-gradient-to-t from-black/80 to-transparent p-1.5 group-hover:flex">
                                        <button type="button" className="rounded bg-black/60 p-1 text-white hover:bg-black/90" title="폴더에서 보기" onClick={() => void revealItemInDir(image.path).catch(() => toast({ title: '파일을 찾지 못했어요', variant: 'destructive' }))}>
                                            <FolderOpen className="h-3.5 w-3.5" />
                                        </button>
                                        <button type="button" className="rounded bg-black/60 p-1 text-white hover:bg-black/90" title="참고 그림으로 넣기" onClick={() => {
                                            void fetch(convertFileSrc(image.path)).then(response => response.blob()).then(blob => filesToRefs([new File([blob], image.path.split(/[\\/]/).pop() || 'gpt.png', { type: blob.type || 'image/png' })])).then(store.addRefs)
                                        }}>
                                            <ImagePlus className="h-3.5 w-3.5" />
                                        </button>
                                        <button type="button" className="rounded bg-black/60 p-1 text-white hover:bg-black/90" title="목록에서만 빼기 (파일은 그대로)" onClick={() => store.removeImage(image.path)}>
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}
