import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Copy, FileSearch, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/use-toast'

/** NovelAI 사용량 응답 원본 보기: 부스터처럼 아직 표기하지 않는 값의 이름을 확인하는 용도. */
export function UsageRawCard({ token }: { token: string }) {
    const [text, setText] = useState('')
    const [loading, setLoading] = useState(false)

    const load = async () => {
        setLoading(true)
        try {
            setText(await invoke<string>('nai_subscription_raw', { token }))
        } catch (error) {
            setText('')
            toast({ title: '응답을 받지 못했어요', description: String(error), variant: 'destructive' })
        } finally {
            setLoading(false)
        }
    }

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text)
            toast({ title: '복사했어요' })
        } catch {
            toast({ title: '복사하지 못했어요. 글자를 직접 골라 복사해 주세요.', variant: 'destructive' })
        }
    }

    return (
        <div className="border border-border/50 rounded-xl p-4 space-y-3 bg-card/30">
            <div className="flex items-center justify-between gap-3">
                <div>
                    <p className="text-sm font-medium">NovelAI 사용량 응답 원본</p>
                    <p className="text-xs text-muted-foreground mt-0.5">지금 쓰는 계정의 /user/subscription 응답을 그대로 보여 줘요. 결제 정보 글자는 (가림)으로 바꿔요.</p>
                </div>
                <div className="flex shrink-0 gap-2">
                    {text && (
                        <Button variant="outline" size="sm" onClick={() => void copy()}>
                            <Copy className="mr-1.5 h-3.5 w-3.5" />복사
                        </Button>
                    )}
                    <Button variant="outline" size="sm" disabled={loading || !token} onClick={() => void load()}>
                        {loading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileSearch className="mr-1.5 h-3.5 w-3.5" />}
                        응답 보기
                    </Button>
                </div>
            </div>
            {text && (
                <textarea
                    readOnly
                    data-allow-context-menu
                    value={text}
                    className="h-64 w-full resize-y rounded-lg border border-border/50 bg-background/60 p-3 font-mono text-xs"
                    onFocus={event => event.currentTarget.select()}
                />
            )}
        </div>
    )
}
