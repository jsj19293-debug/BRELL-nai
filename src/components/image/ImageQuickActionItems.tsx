import { Brush, Cloud, Copy, Eraser, FileSearch, FolderOpen, Image as ImageIcon, Paintbrush, RotateCcw, Lock, Save, Shirt, Sprout, Users, Wand2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useSettingsStore } from '@/stores/settings-store'

interface ImageQuickActionItemsProps {
    onSaveAs?: () => void
    onCopy?: () => void
    onRegenerate?: () => void
    regenerateDisabled?: boolean
    onExifDirectAction?: () => void
    onOpenExifManager?: () => void
    onOpenSmartTools?: () => void
    onInpaint?: () => void
    onI2I?: () => void
    onDrawOver?: () => void
    /** 후처리 (말풍선 · 에셋 · 이미지 템플릿) */
    onPostprocess?: () => void
    /** 현재 시드값 저장 (시드 보관함) */
    onSaveSeed?: () => void
    /** 현재 시드값 고정 */
    onLockSeed?: () => void
    onAddReference?: () => void
    /** 캐디북에 캐릭터로 추가 (레퍼런스 + 캐릭터 프롬프트를 같이 저장) */
    onAddToCadybook?: () => void
    onLoadMetadata?: () => void
    onOpenFolder?: () => void
    folderDisabled?: boolean
    onR2DirectUpload?: () => void
}

export function ImageQuickActionItems({
    onSaveAs,
    onCopy,
    onRegenerate,
    regenerateDisabled = false,
    onExifDirectAction,
    onOpenExifManager,
    onOpenSmartTools,
    onInpaint,
    onI2I,
    onDrawOver,
    onPostprocess,
    onSaveSeed,
    onLockSeed,
    onAddReference,
    onAddToCadybook,
    onLoadMetadata,
    onOpenFolder,
    folderDisabled = false,
    onR2DirectUpload,
}: ImageQuickActionItemsProps) {
    const { t } = useTranslation()
    const showExifDirectAction = useSettingsStore(s => s.expertExifDirectActionEnabled && Boolean(onExifDirectAction))
    const showExifQuickAction = useSettingsStore(s => s.expertExifManagerEnabled && s.expertExifQuickActionEnabled && Boolean(onOpenExifManager))
    const showR2DirectUpload = useSettingsStore(s => s.expertR2DirectUploadEnabled && Boolean(onR2DirectUpload))
    const hasFileActions = Boolean(onSaveAs || onCopy || onRegenerate)
    const hasExifActions = showExifDirectAction || showExifQuickAction
    const hasPrimaryActions = Boolean(onOpenSmartTools)
    const hasEditorActions = Boolean(onInpaint || onI2I || onDrawOver || onPostprocess || onSaveSeed || onLockSeed)
    const hasToolActions = hasPrimaryActions || hasEditorActions
    const hasReferenceActions = Boolean(onAddReference || onAddToCadybook || onLoadMetadata || onOpenFolder)

    return (
        <>
            {onSaveAs && <ContextMenuItem onClick={onSaveAs}><Save className="mr-2 h-4 w-4 text-cyan-400" />{t('actions.saveAs')}</ContextMenuItem>}
            {onCopy && <ContextMenuItem onClick={onCopy}><Copy className="mr-2 h-4 w-4 text-blue-400" />{t('actions.copy')}</ContextMenuItem>}
            {onRegenerate && <ContextMenuItem onClick={onRegenerate} disabled={regenerateDisabled}><RotateCcw className="mr-2 h-4 w-4 text-amber-400" />{t('actions.regenerate')}</ContextMenuItem>}

            {showExifDirectAction && <ContextMenuItem onClick={onExifDirectAction}><Eraser className="mr-2 h-4 w-4 text-rose-400" />{t('exif.directAction')}</ContextMenuItem>}
            {showExifQuickAction && <ContextMenuItem onClick={onOpenExifManager}><Eraser className="mr-2 h-4 w-4 text-rose-400" />{t('exif.quickAction')}</ContextMenuItem>}

            {onOpenSmartTools && <ContextMenuItem onClick={onOpenSmartTools}><Wand2 className="mr-2 h-4 w-4 text-purple-400" />{t('smartTools.title')}</ContextMenuItem>}
            {(hasFileActions || hasExifActions || hasPrimaryActions) && hasEditorActions && <ContextMenuSeparator />}
            {onI2I && <ContextMenuItem onClick={onI2I}><ImageIcon className="mr-2 h-4 w-4 text-indigo-400" />{t('tools.i2i.title')}</ContextMenuItem>}
            {onInpaint && <ContextMenuItem onClick={onInpaint}><Paintbrush className="mr-2 h-4 w-4 text-pink-400" />{t('tools.inpainting.title')}</ContextMenuItem>}
            {onDrawOver && <ContextMenuItem onClick={onDrawOver}><Brush className="mr-2 h-4 w-4 text-lime-400" />{t('smartTools.drawOver')}</ContextMenuItem>}
            {onPostprocess && <ContextMenuItem onClick={onPostprocess} data-postprocess-menu><Wand2 className="mr-2 h-4 w-4 text-fuchsia-400" />{t('postprocess.menu', '후처리')}</ContextMenuItem>}
            {onSaveSeed && <ContextMenuItem onClick={onSaveSeed} data-save-seed><Sprout className="mr-2 h-4 w-4 text-emerald-400" />{t('seedVault.saveCurrent', '현재 시드값 저장')}</ContextMenuItem>}
            {onLockSeed && <ContextMenuItem onClick={onLockSeed} data-lock-seed><Lock className="mr-2 h-4 w-4 text-red-400" />{t('seedVault.lockCurrent', '현재 시드값 고정')}</ContextMenuItem>}

            {hasToolActions && hasReferenceActions && <ContextMenuSeparator />}
            {onAddReference && <ContextMenuItem onClick={onAddReference}><Users className="mr-2 h-4 w-4 text-emerald-400" />{t('actions.addAsRef')}</ContextMenuItem>}
            {onAddToCadybook && <ContextMenuItem onClick={onAddToCadybook} data-add-cadybook><Shirt className="mr-2 h-4 w-4 text-pink-400" />캐디북에 추가 (사진 + 외형 / 의상)</ContextMenuItem>}
            {onLoadMetadata && <ContextMenuItem onClick={onLoadMetadata}><FileSearch className="mr-2 h-4 w-4 text-yellow-400" />{t('metadata.loadFromImage')}</ContextMenuItem>}
            {onOpenFolder && <ContextMenuItem onClick={onOpenFolder} disabled={folderDisabled}><FolderOpen className="mr-2 h-4 w-4 text-orange-400" />{t('actions.openFolder')}</ContextMenuItem>}

            {(hasFileActions || hasExifActions || hasToolActions || hasReferenceActions) && showR2DirectUpload && <ContextMenuSeparator />}
            {showR2DirectUpload && <ContextMenuItem onClick={onR2DirectUpload}><Cloud className="mr-2 h-4 w-4 text-sky-400" />{t('scene.r2DirectUpload.title')}</ContextMenuItem>}
        </>
    )
}
