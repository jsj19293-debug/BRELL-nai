import { Eraser, Feather, Lock, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { getAuthTokenLabel, normalizeAuthTokenList } from '@/lib/auth-token-list'
import { useAuthStore } from '@/stores/auth-store'
import { usePrivacyStore } from '@/stores/privacy-store'
import { useSettingsStore } from '@/stores/settings-store'

const PRIVACY_MINUTES = [5, 10, 15, 30]

function Item({ icon, title, description, children, first }: {
    icon: React.ReactNode
    title: string
    description: string
    children: React.ReactNode
    first?: boolean
}) {
    return (
        <div className={cn('flex items-center justify-between gap-4', !first && 'pt-4 border-t border-border/30')}>
            <div className="space-y-0.5">
                <label className="text-sm font-medium flex items-center gap-2">{icon}{title}</label>
                <p className="text-xs text-muted-foreground">{description}</p>
            </div>
            {children}
        </div>
    )
}

/** 설정 › 생성: 가속 모드 · 태그 약화 · EXIF 제거 */
export function GenerationSettingsSection() {
    const token = useAuthStore(state => state.token)
    const tokens = useAuthStore(state => state.tokens)
    const accounts = normalizeAuthTokenList(token, tokens)
    const settings = useSettingsStore()
    const excluded = settings.accelerationExcludedTokens
    const usable = accounts.filter(account => !excluded.includes(account)).length

    const toggleAccount = (account: string, include: boolean) => {
        const next = include ? excluded.filter(value => value !== account) : [...excluded.filter(value => value !== account), account]
        settings.setAccelerationExcludedTokens(next)
    }

    return (
        <section className="space-y-6">
            <div>
                <h3 className="text-xl font-semibold">생성</h3>
                <p className="text-sm text-muted-foreground mt-1">생성 버튼 위 스위치 세 개(가속 모드 · 태그 약화 · EXIF 제거)의 세부 설정이에요.</p>
            </div>
            <div className="border border-border/50 rounded-xl p-6 space-y-4 bg-card/30">
                <Item
                    first
                    icon={<Zap className="h-4 w-4 text-yellow-500" />}
                    title="가속 모드"
                    description="켜면 아래에서 체크한 계정이 각각 한 장씩 동시에 생성해요. 계정이 2개 이상 있어야 해요."
                >
                    <Switch
                        checked={settings.accelerationEnabled}
                        disabled={accounts.length < 2}
                        onChange={event => settings.setAccelerationEnabled(event.target.checked)}
                    />
                </Item>
                <div className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">가속에 쓰는 계정 {usable}/{accounts.length}개 (계정 등록은 설정 › API)</p>
                    {accounts.map((account, index) => (
                        <label key={account} className="flex items-center gap-2 rounded-lg border border-border/40 px-3 py-2 text-sm">
                            <input
                                type="checkbox"
                                className="h-4 w-4 accent-primary"
                                checked={!excluded.includes(account)}
                                onChange={event => toggleAccount(account, event.target.checked)}
                            />
                            <span className="text-muted-foreground">계정 {index + 1}</span>
                            <span className="font-mono text-xs">{getAuthTokenLabel(account)}</span>
                            {account === token && <span className="ml-auto text-xs text-primary">지금 쓰는 계정</span>}
                        </label>
                    ))}
                    {accounts.length === 0 && <p className="text-xs text-muted-foreground">등록한 계정이 없어요.</p>}
                </div>

                <Item
                    icon={<Feather className="h-4 w-4 text-sky-500" />}
                    title="태그 약화"
                    description="켜면 기본 프롬프트 아래 칸(추가 · 씬 · 세부)을 값:: … ::로 감싸 보내요. 기본 프롬프트는 그대로 둬요."
                >
                    <Switch
                        checked={settings.weakenGeneralTags}
                        onChange={event => settings.setWeakenGeneralTags(event.target.checked)}
                    />
                </Item>
                <div className="space-y-2">
                    <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">약화 값</span>
                        <span className="font-mono">{settings.generalTagWeight.toFixed(2)}</span>
                    </div>
                    <Slider
                        value={[settings.generalTagWeight]}
                        onValueChange={([value]) => settings.setGeneralTagWeight(value)}
                        min={0.3}
                        max={1}
                        step={0.05}
                        className="w-full"
                    />
                    <p className="text-xs text-muted-foreground">0.30 ~ 1.00, 기본 0.75. 낮을수록 약하게 들어가요.</p>
                </div>

                <Item
                    icon={<Eraser className="h-4 w-4 text-rose-500" />}
                    title="EXIF 제거"
                    description="켜면 저장할 때 그림에서 프롬프트 · 시드 같은 생성 정보를 지워요. 지운 그림은 불러오기로 설정을 되살릴 수 없어요."
                >
                    <Switch
                        checked={settings.stripExifOnSave}
                        onChange={event => settings.setStripExifOnSave(event.target.checked)}
                    />
                </Item>
            </div>
        </section>
    )
}

/** 설정 › 프라이버시 */
export function PrivacySettingsSection() {
    const enabled = useSettingsStore(state => state.privacyEnabled)
    const minutes = useSettingsStore(state => state.privacyMinutes)
    const lockOnHide = useSettingsStore(state => state.privacyLockOnHide)
    const setEnabled = useSettingsStore(state => state.setPrivacyEnabled)
    const setMinutes = useSettingsStore(state => state.setPrivacyMinutes)
    const setLockOnHide = useSettingsStore(state => state.setPrivacyLockOnHide)

    return (
        <section className="space-y-6">
            <div>
                <h3 className="text-xl font-semibold">프라이버시</h3>
                <p className="text-sm text-muted-foreground mt-1">자리를 비우면 화면을 가려요.</p>
            </div>
            <div className="border border-border/50 rounded-xl p-6 space-y-4 bg-card/30">
                <Item
                    first
                    icon={<Lock className="h-4 w-4 text-primary" />}
                    title="프라이버시 모드"
                    description="정한 시간 동안 이 창에서 움직임이 없으면 화면을 흐리게 가리고 잠가요. 잠겨 있어도 생성은 계속돼요."
                >
                    <Switch checked={enabled} onChange={event => setEnabled(event.target.checked)} />
                </Item>
                <div className={cn('space-y-4', !enabled && 'opacity-50')}>
                    <div className="flex items-center justify-between gap-4 pt-4 border-t border-border/30">
                        <span className="text-sm font-medium">잠그기까지</span>
                        <div className="flex gap-1 rounded-lg bg-muted/40 p-1">
                            {PRIVACY_MINUTES.map(value => (
                                <button
                                    key={value}
                                    type="button"
                                    disabled={!enabled}
                                    onClick={() => setMinutes(value)}
                                    className={cn(
                                        'h-8 rounded-md px-3 text-sm font-medium transition-colors',
                                        minutes === value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                                    )}
                                >
                                    {value}분
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="flex items-center justify-between gap-4 pt-4 border-t border-border/30">
                        <span className="text-sm font-medium">바로 잠그기</span>
                        <span className="flex gap-1">
                            <kbd className="rounded border border-border/60 bg-muted/50 px-2 py-0.5 text-xs">Ctrl</kbd>
                            <kbd className="rounded border border-border/60 bg-muted/50 px-2 py-0.5 text-xs">L</kbd>
                        </span>
                    </div>
                    <Item
                        icon={null}
                        title="창을 내리면 바로 잠그기"
                        description="창을 최소화하거나 가리면 기다리지 않고 바로 잠가요."
                    >
                        <Switch checked={lockOnHide} disabled={!enabled} onChange={event => setLockOnHide(event.target.checked)} />
                    </Item>
                    <div className="pt-4 border-t border-border/30">
                        <Button variant="outline" size="sm" disabled={!enabled} onClick={() => usePrivacyStore.getState().lock('manual')}>
                            <Lock className="mr-2 h-3.5 w-3.5" />지금 잠가 보기
                        </Button>
                    </div>
                </div>
            </div>
        </section>
    )
}
