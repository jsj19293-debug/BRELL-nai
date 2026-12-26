import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { relaunch } from '@tauri-apps/plugin-process'
import { FolderSearch, Loader2, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/components/ui/use-toast'
import { buildRestoreBackup, type RestoreResult, type RestoreScan } from '@/lib/image-restore'
import { flushAllPendingWrites, importAllData } from '@/lib/indexed-db'
import { lastAutoFileBackup, runAutoFileBackup } from '@/lib/auto-file-backup'
import { useSettingsStore } from '@/stores/settings-store'

/**
 * 설정 › 백업: 「이미지에서 복원」과 자동백업.
 * 이미지에서 복원은 앱 데이터가 지워졌을 때, 저장 폴더에 남은 이미지 안의 프롬프트로
 * 작품 · 씬 · 캐릭터 프롬프트를 다시 만든다.
 */
export function ImageRestoreCard() {
    const [scanning, setScanning] = useState(false)
    const [applying, setApplying] = useState(false)
    const [pending, setPending] = useState<{ root: string; sceneDir: 'nightmare' | 'nais'; result: RestoreResult } | null>(null)
    const [backingUp, setBackingUp] = useState(false)
    const [last, setLast] = useState(lastAutoFileBackup())

    const handleScan = async () => {
        try {
            const { savePath, useAbsolutePath } = useSettingsStore.getState()
            const picked = await open({
                title: '이미지 저장 폴더 고르기 (Nightmare_Scene 폴더가 들어 있는 폴더)',
                directory: true,
                multiple: false,
                defaultPath: useAbsolutePath && savePath ? savePath : undefined,
            })
            if (!picked || typeof picked !== 'string') return
            setScanning(true)
            const scan = await invoke<RestoreScan>('restore_scan_images', { root: picked })
            const result = buildRestoreBackup(scan)
            if (result.summary.scenes === 0 && result.summary.characters === 0) {
                toast({
                    title: '되살릴 것을 찾지 못했어요',
                    description: '이 폴더 안에 Nightmare_Scene 폴더나 Nightmare 이미지가 없습니다. 이미지가 저장되던 폴더를 골라 주세요.',
                    variant: 'destructive',
                })
                return
            }
            const sceneDir = scan.sceneRoot && /NAIS_Scene$/i.test(scan.sceneRoot) ? 'nais' : 'nightmare'
            setPending({ root: picked, sceneDir, result })
        } catch (error) {
            console.error('Image restore scan failed:', error)
            toast({ title: '이미지를 읽지 못했어요', description: String(error), variant: 'destructive' })
        } finally {
            setScanning(false)
        }
    }

    const handleApply = async () => {
        if (!pending) return
        const { root, sceneDir, result } = pending
        setPending(null)
        setApplying(true)
        try {
            const imported = await importAllData(result.backup, true)
            if (imported.failed.length > 0 || imported.success.length === 0) {
                throw new Error(`Restore verification failed (${imported.failed.length} failed)`)
            }
            // 이미지가 저장되던 폴더를 다시 저장 위치로 잡는다 (씬 이미지가 그 폴더와 이어지도록).
            const settings = useSettingsStore.getState()
            settings.applyStorageNaming(sceneDir, {})
            settings.setSavePath(root, true)
            await flushAllPendingWrites()
            toast({ title: '복원했어요', description: '앱을 다시 켭니다.', variant: 'success' })
            await relaunch()
        } catch (error) {
            console.error('Image restore failed:', error)
            setApplying(false)
            toast({ title: '복원하지 못했어요', description: String(error), variant: 'destructive' })
        }
    }

    const handleBackupNow = async () => {
        setBackingUp(true)
        try {
            const result = await runAutoFileBackup(true)
            setLast(lastAutoFileBackup())
            if (result.path) toast({ title: '백업했어요', description: result.path, variant: 'success' })
            else toast({ title: '백업할 내용이 없어요', description: '씬과 캐릭터 프롬프트가 비어 있습니다.' })
        } catch (error) {
            console.error('Auto file backup failed:', error)
            toast({ title: '백업하지 못했어요', description: String(error), variant: 'destructive' })
        } finally {
            setBackingUp(false)
        }
    }

    const summary = pending?.result.summary

    return (
        <div className="border border-border/50 rounded-xl p-6 space-y-6 bg-card/30">
            <div className="flex items-center justify-between gap-4">
                <div className="space-y-1">
                    <label className="text-sm font-medium flex items-center gap-2">
                        <Save className="h-4 w-4 text-blue-500" />
                        자동백업
                    </label>
                    <p className="text-xs text-muted-foreground">
                        설정 전체를 이미지 저장 폴더 안의 Nightmare_Backups 폴더에 파일로 남깁니다. 앱을 켠 뒤 1분에 한 번, 그 뒤로 30분마다 바뀐 것이 있을 때 남기고 최근 10개를 둡니다. 앱 데이터가 지워져도 이 파일은 남고, 위의 「백업 복원」으로 불러옵니다.
                    </p>
                    <p className="text-xs text-muted-foreground break-all">
                        {last.path && last.time ? `마지막 자동백업: ${new Date(last.time).toLocaleString()} · ${last.path}` : '마지막 자동백업: 아직 없음'}
                    </p>
                </div>
                <Button variant="outline" onClick={handleBackupNow} disabled={backingUp} className="shrink-0">
                    {backingUp ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Save className="h-4 w-4 mr-2" />}
                    지금 백업
                </Button>
            </div>

            <div className="border-t border-border/30 pt-6 flex items-center justify-between gap-4">
                <div className="space-y-1">
                    <label className="text-sm font-medium flex items-center gap-2">
                        <FolderSearch className="h-4 w-4 text-amber-500" />
                        이미지에서 복원
                    </label>
                    <p className="text-xs text-muted-foreground">
                        백업 파일이 없을 때 씁니다. 저장 폴더에 남은 이미지 안의 프롬프트를 읽어 작품, 씬, 씬 프롬프트, 캐릭터 프롬프트, 기본 프롬프트를 다시 만듭니다. 이미지와 폴더는 건드리지 않습니다. 지금 있는 씬 · 캐릭터 프롬프트 · 기본 프롬프트는 복원한 것으로 바뀝니다.
                    </p>
                </div>
                <Button variant="outline" onClick={handleScan} disabled={scanning || applying} className="shrink-0">
                    {scanning || applying ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <FolderSearch className="h-4 w-4 mr-2" />}
                    {scanning ? '이미지 읽는 중' : applying ? '복원하는 중' : '이미지에서 복원'}
                </Button>
            </div>

            <Dialog open={!!pending} onOpenChange={(isOpen) => { if (!isOpen) setPending(null) }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>이미지에서 복원</DialogTitle>
                        <DialogDescription>
                            이 내용으로 씬, 캐릭터 프롬프트, 기본 프롬프트를 바꾸고 앱을 다시 켭니다.
                        </DialogDescription>
                    </DialogHeader>
                    {summary && (
                        <div className="space-y-1 text-sm">
                            <p>작품 {summary.presets}개 · 씬 {summary.scenes}개 · 이미지 {summary.images}장</p>
                            <p>캐릭터 프롬프트 {summary.characters}개</p>
                            <p>캐릭터씬으로 이은 작품 {summary.characterScenes}개</p>
                            <p>기본 프롬프트: {summary.basePrompt ? '찾음' : '못 찾음'}</p>
                            {summary.unreadable.length > 0 && (
                                <div className="pt-2">
                                    <p className="text-xs text-muted-foreground">프롬프트를 못 읽었거나 확인이 필요한 씬 {summary.unreadable.length}개</p>
                                    <div className="max-h-32 overflow-y-auto rounded border border-border/40 p-2 text-xs text-muted-foreground">
                                        {summary.unreadable.map(name => <p key={name}>{name}</p>)}
                                    </div>
                                </div>
                            )}
                            {summary.skipped.length > 0 && (
                                <p className="text-xs text-muted-foreground">씬 폴더가 없어 건너뛴 폴더: {summary.skipped.join(', ')}</p>
                            )}
                        </div>
                    )}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setPending(null)}>취소</Button>
                        <Button onClick={handleApply}>복원</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}
