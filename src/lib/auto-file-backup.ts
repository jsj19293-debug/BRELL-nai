/**
 * 자동백업: 설정 전체(작품 · 씬 · 캐릭터 프롬프트 · 앱 설정)를 이미지 저장 폴더 안의
 * Nightmare_Backups 폴더에 JSON 파일로 남긴다. 앱 데이터 폴더가 통째로 지워져도 이 파일은 남는다.
 * 설정 › 백업의 「백업 복원」으로 그대로 불러올 수 있다.
 */
import { outputDirName } from '@/lib/storage-naming'
import { join } from '@tauri-apps/api/path'
import { exists, mkdir, readDir, remove, writeTextFile } from '@tauri-apps/plugin-fs'
import { exportAllData, flushAllPendingWrites } from '@/lib/indexed-db'
import { useSettingsStore } from '@/stores/settings-store'
import { resolveConfiguredFolder } from '@/lib/storage-migration'

export const AUTO_BACKUP_DIRECTORY = 'Nightmare_Backups'
export const AUTO_BACKUP_PREFIX = 'nightmare-auto-backup-'
export const AUTO_BACKUP_KEEP = 10
const FIRST_DELAY_MS = 60 * 1000
const INTERVAL_MS = 30 * 60 * 1000
const LAST_PATH_KEY = 'nightmare-auto-file-backup-path'
const LAST_TIME_KEY = 'nightmare-auto-file-backup-time'

let lastFingerprint = ''
let timer: ReturnType<typeof setInterval> | null = null

/** 백업할 내용이 있는지: 씬이나 캐릭터 프롬프트가 하나도 없는 빈 상태는 백업하지 않는다 (좋은 백업을 밀어내지 않게). */
export function hasBackupWorthyData(backup: Record<string, unknown>): boolean {
    const state = (key: string) => (backup[key] as { state?: Record<string, unknown> } | undefined)?.state
    const presets = state('nais2-forge-scenes')?.presets
    const scenes = Array.isArray(presets)
        ? presets.reduce((sum: number, preset: { scenes?: unknown[] }) => sum + (Array.isArray(preset?.scenes) ? preset.scenes.length : 0), 0)
        : 0
    const characters = state('nais2-forge-character-prompts')
    const characterCount = (Array.isArray(characters?.characters) ? characters.characters.length : 0)
        + (Array.isArray(characters?.presets) ? characters.presets.length : 0)
    return scenes > 0 || characterCount > 0
}

export async function autoBackupDirectory(): Promise<string> {
    const { savePath, useAbsolutePath } = useSettingsStore.getState()
    const outputDirectory = await resolveConfiguredFolder(savePath, useAbsolutePath, outputDirName())
    return join(outputDirectory, AUTO_BACKUP_DIRECTORY)
}

async function prune(directory: string): Promise<void> {
    const entries = await readDir(directory)
    const backups = entries
        .filter(entry => entry.isFile && entry.name?.startsWith(AUTO_BACKUP_PREFIX) && entry.name.endsWith('.json'))
        .sort((left, right) => left.name.localeCompare(right.name))
    while (backups.length > AUTO_BACKUP_KEEP) {
        const oldest = backups.shift()
        if (!oldest?.name) break
        try {
            await remove(await join(directory, oldest.name))
        } catch (error) {
            console.warn('[AutoFileBackup] Failed to remove old backup:', error)
            break
        }
    }
}

export interface AutoBackupResult {
    /** 만든 파일 경로. 바뀐 것이 없거나 빈 상태라 건너뛰었으면 null */
    path: string | null
    reason?: 'empty' | 'unchanged'
}

/** 지금 백업한다. force가 아니면 지난 백업과 내용이 같을 때 건너뛴다. */
export async function runAutoFileBackup(force = false): Promise<AutoBackupResult> {
    await flushAllPendingWrites()
    const backup = await exportAllData()
    if (!hasBackupWorthyData(backup)) return { path: null, reason: 'empty' }

    const { _exportedAt, ...rest } = backup as Record<string, unknown>
    void _exportedAt
    const fingerprint = JSON.stringify(rest)
    if (!force && fingerprint === lastFingerprint) return { path: null, reason: 'unchanged' }

    const directory = await autoBackupDirectory()
    if (!(await exists(directory))) await mkdir(directory, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const path = await join(directory, `${AUTO_BACKUP_PREFIX}${stamp}.json`)
    await writeTextFile(path, JSON.stringify(backup))
    lastFingerprint = fingerprint
    localStorage.setItem(LAST_PATH_KEY, path)
    localStorage.setItem(LAST_TIME_KEY, new Date().toISOString())
    await prune(directory)
    console.log(`[AutoFileBackup] Created ${path}`)
    return { path }
}

export function lastAutoFileBackup(): { path: string | null; time: string | null } {
    return { path: localStorage.getItem(LAST_PATH_KEY), time: localStorage.getItem(LAST_TIME_KEY) }
}

/** 앱을 켠 뒤 1분에 한 번, 그 뒤로 30분마다 (바뀐 것이 있을 때만) 백업한다. */
export function startAutoFileBackup(): void {
    if (timer) return
    const run = () => {
        runAutoFileBackup().catch(error => console.warn('[AutoFileBackup] Failed:', error))
    }
    setTimeout(run, FIRST_DELAY_MS)
    timer = setInterval(run, INTERVAL_MS)
}
