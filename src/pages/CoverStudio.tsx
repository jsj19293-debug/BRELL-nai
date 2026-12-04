import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clapperboard } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CoverMaker } from '@/components/cover/CoverMaker'
import { useSceneStore } from '@/stores/scene-store'

const NO_PRESET = '__none__'

/**
 * 표지 탭: 작품(씬 프리셋)의 씬 이미지나 파일에서 고른 이미지로 움직이는 WebP 표지를 만든다.
 * 본체는 씬 모드의 표지 창과 같은 CoverMaker.
 */
export default function CoverStudio() {
    const { t } = useTranslation()
    const presets = useSceneStore(state => state.presets)
    const activePresetId = useSceneStore(state => state.activePresetId)
    const [presetId, setPresetId] = useState<string>(() => activePresetId || NO_PRESET)
    const [busy, setBusy] = useState(false)

    // 작품이 지워졌으면 '작품 없음'으로
    useEffect(() => {
        if (presetId !== NO_PRESET && !presets.some(preset => preset.id === presetId)) setPresetId(NO_PRESET)
    }, [presets, presetId])

    const preset = useMemo(() => presets.find(item => item.id === presetId) || null, [presets, presetId])

    return (
        <div className="flex h-full min-h-0 flex-col p-3" data-cover-studio>
            <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-border/60 bg-card/40">
                <div className="flex flex-wrap items-center gap-3 border-b border-border/40 px-4 py-2.5">
                    <h1 className="flex items-center gap-2 text-sm font-bold">
                        <Clapperboard className="h-4 w-4 text-primary" />
                        {t('cover.title', 'WebP 표지')}
                    </h1>
                    <span className="hidden text-xs text-muted-foreground md:inline">
                        {t('cover.desc', '작품의 씬 이미지나 파일을 골라 전환 · 라이브 흔들림을 넣고, 바베 · 에덴 크기로 압축해 저장합니다.')}
                    </span>
                    <div className="ml-auto flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">{t('cover.preset', '작품')}</span>
                        <Select value={presetId} onValueChange={setPresetId} disabled={busy}>
                            <SelectTrigger className="h-8 w-[220px] text-xs">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={NO_PRESET}>{t('cover.noPreset', '작품 없음 · 파일만')}</SelectItem>
                                {presets.map(item => (
                                    <SelectItem key={item.id} value={item.id}>
                                        {item.name} ({item.scenes.filter(scene => scene.images.length > 0).length})
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <CoverMaker
                        presetId={preset?.id ?? null}
                        presetName={preset?.name ?? ''}
                        scenes={preset?.scenes ?? []}
                        allowFiles
                        onBusyChange={setBusy}
                    />
                </div>
            </section>
        </div>
    )
}
