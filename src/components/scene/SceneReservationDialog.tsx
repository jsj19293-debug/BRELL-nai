import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { SceneReservationPanel } from '@/components/scene/SceneReservationPanel'

let pendingOpen = false

/** 다른 화면(시드 보관함 등)에서 예약 창을 열어 달라고 할 때. 씬 모드가 아직 안 떠 있어도 뜨자마자 연다. */
export function requestReservationOpen() {
    pendingOpen = true
    window.dispatchEvent(new CustomEvent('nightmare:open-reservation'))
}

/** 씬 모드가 열어 달라는 요청을 받아 간다 */
export function takeReservationOpen(): boolean {
    const pending = pendingOpen
    pendingOpen = false
    return pending
}

/** 씬 모드에서 여는 예약대형 창. 지금 보던 작품이 씬 목록에 미리 체크돼 있다. */
export function SceneReservationDialog({ open, onOpenChange, presetId }: { open: boolean; onOpenChange: (open: boolean) => void; presetId: string | null }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex h-[90vh] w-[96vw] max-w-[96vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[96vw]">
                <DialogTitle className="sr-only">예약대형</DialogTitle>
                <div className="min-h-0 flex-1">
                    {open && <SceneReservationPanel initialPresetIds={presetId ? [presetId] : []} />}
                </div>
            </DialogContent>
        </Dialog>
    )
}
