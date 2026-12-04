import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CoverMaker } from '@/components/cover/CoverMaker'
import type { SceneCard } from '@/stores/scene-store'

interface SceneCoverDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    presetId: string
    presetName: string
    /** 씬 모드에 보이는 순서 그대로 */
    scenes: SceneCard[]
    /** 선택 모드에서 열면 고른 씬이 처음부터 담겨 있다 */
    initialSceneIds?: string[]
}

/** 씬 모드에서 여는 WebP 표지 만들기 창 (본체는 표지 탭과 같은 CoverMaker) */
export function SceneCoverDialog({ open, onOpenChange, presetId, presetName, scenes, initialSceneIds }: SceneCoverDialogProps) {
    const { t } = useTranslation()
    const [busy, setBusy] = useState(false)
    return (
        <Dialog open={open} onOpenChange={(value: boolean) => { if (!busy) onOpenChange(value) }}>
            <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-primary" />
                        {t('scene.cover.title', 'WebP 표지 만들기')}
                    </DialogTitle>
                    <DialogDescription>
                        {t('scene.cover.desc', '씬을 누른 순서대로 표지에 들어갑니다. 전환 · 움직임 효과를 넣고 목표 용량에 맞춰 압축해요.')}
                    </DialogDescription>
                </DialogHeader>
                <CoverMaker
                    presetId={presetId}
                    presetName={presetName}
                    scenes={scenes}
                    initialSceneIds={initialSceneIds}
                    onBusyChange={setBusy}
                />
            </DialogContent>
        </Dialog>
    )
}
