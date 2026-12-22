import { Zap } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { useAuthStore } from '@/stores/auth-store'
import { useGenerationStore } from '@/stores/generation-store'
import { useSceneStore } from '@/stores/scene-store'
import { useSettingsStore } from '@/stores/settings-store'
import { normalizeAuthTokenList } from '@/lib/auth-token-list'

function MiniSwitch({ checked, disabled, label, onChange }: {
    checked: boolean
    disabled?: boolean
    label: string
    onChange: (checked: boolean) => void
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            disabled={disabled}
            onClick={() => onChange(!checked)}
            className={cn(
                'relative h-[18px] w-8 shrink-0 rounded-full transition-colors',
                checked ? 'bg-primary' : 'bg-input',
                disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
            )}
        >
            <span className={cn(
                'absolute left-0.5 top-0.5 h-[14px] w-[14px] rounded-full bg-background shadow transition-transform',
                checked && 'translate-x-[14px]',
            )} />
        </button>
    )
}

/** 생성 버튼 위 한 줄: 가속 모드 · 태그 약화 · EXIF 제거 (Atelier 0.3.0에서 옮김). */
export function GenerationToggles() {
    const { t } = useTranslation()
    const accelerationEnabled = useSettingsStore(state => state.accelerationEnabled)
    const setAccelerationEnabled = useSettingsStore(state => state.setAccelerationEnabled)
    const excluded = useSettingsStore(state => state.accelerationExcludedTokens)
    const weakenGeneralTags = useSettingsStore(state => state.weakenGeneralTags)
    const setWeakenGeneralTags = useSettingsStore(state => state.setWeakenGeneralTags)
    const generalTagWeight = useSettingsStore(state => state.generalTagWeight)
    const stripExifOnSave = useSettingsStore(state => state.stripExifOnSave)
    const setStripExifOnSave = useSettingsStore(state => state.setStripExifOnSave)
    const token = useAuthStore(state => state.token)
    const tokens = useAuthStore(state => state.tokens)
    // 훅은 둘 다 항상 부른다 (a || b 로 묶으면 생성이 시작될 때 훅 개수가 달라져 화면 전체가 꺼진다).
    const mainRunning = useGenerationStore(state => state.isGenerating)
    const sceneRunning = useSceneStore(state => state.isGenerating)
    const running = mainRunning || sceneRunning

    const accounts = normalizeAuthTokenList(token, tokens)
    const usable = accounts.filter(account => !excluded.includes(account)).length
    const accelerationAvailable = accounts.length >= 2
    const accelerationOn = accelerationEnabled && accelerationAvailable

    return (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 text-xs font-medium text-muted-foreground">
            <label
                className={cn('flex items-center gap-1.5', accelerationAvailable ? 'cursor-pointer' : 'opacity-50')}
                title={accelerationAvailable
                    ? t('acceleration.tip', '켜면 체크한 계정이 각각 한 장씩 동시에 생성해요. 등록 계정 {{count}}개 · 가속에 쓰는 계정 {{usable}}개 (설정 › 생성)', { count: accounts.length, usable })
                    : t('acceleration.needAccounts', '계정을 2개 이상 등록해야 쓸 수 있어요 (설정 › API)')}
            >
                <Zap className={cn('h-3 w-3', accelerationOn && 'text-primary')} />
                {t('acceleration.label', '가속 모드')}
                <MiniSwitch
                    label={t('acceleration.label', '가속 모드')}
                    checked={accelerationOn}
                    disabled={!accelerationAvailable || running}
                    onChange={setAccelerationEnabled}
                />
            </label>
            <label
                className="flex cursor-pointer items-center gap-1.5"
                title={t('weaken.tip', '켜면 기본 프롬프트 아래 칸(추가 · 씬 · 세부)을 {{weight}}:: … ::로 감싸 보내요. 값은 설정 › 생성에서 바꿔요', { weight: generalTagWeight.toFixed(2) })}
            >
                {t('weaken.label', '태그 약화')}
                {weakenGeneralTags && (
                    <span className="font-mono text-[11px] font-semibold tabular-nums text-primary">{generalTagWeight.toFixed(2)}</span>
                )}
                <MiniSwitch
                    label={t('weaken.label', '태그 약화')}
                    checked={weakenGeneralTags}
                    onChange={setWeakenGeneralTags}
                />
            </label>
            <label
                className="flex cursor-pointer items-center gap-1.5"
                title={stripExifOnSave
                    ? t('exifStrip.onTip', '켜짐: 저장하는 이미지에서 EXIF와 프롬프트 메타데이터를 지워요')
                    : t('exifStrip.offTip', '꺼짐: 저장하는 이미지에 EXIF와 프롬프트 메타데이터를 남겨요')}
            >
                {t('exifStrip.label', 'EXIF 제거')}
                <MiniSwitch
                    label={t('exifStrip.label', 'EXIF 제거')}
                    checked={stripExifOnSave}
                    onChange={setStripExifOnSave}
                />
            </label>
        </div>
    )
}
