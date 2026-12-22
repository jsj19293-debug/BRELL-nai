import { create } from 'zustand'

export type PrivacyLockReason = 'idle' | 'manual' | 'hidden'

interface PrivacyState {
    locked: boolean
    reason: PrivacyLockReason
    lock: (reason?: PrivacyLockReason) => void
    unlock: () => void
}

/** 프라이버시 모드의 잠금 상태. 설정값(켜짐 · 분 · 창 내리면 잠금)은 settings-store에 저장한다. */
export const usePrivacyStore = create<PrivacyState>((set, get) => ({
    locked: false,
    reason: 'idle',
    lock: (reason = 'manual') => {
        if (get().locked) return
        ;(document.activeElement as HTMLElement | null)?.blur?.()
        set({ locked: true, reason })
    },
    unlock: () => set({ locked: false }),
}))
