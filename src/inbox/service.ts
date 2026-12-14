// Ported from NAIS3-Custom (seotk0319/NAIS3-Custom @ 05b3313, based on sunanakgo/NAIS3), GPL-3.0.
// 원본은 Electron 메인 프로세스에서 돌았다. NAIS2-Forge에서는 웹뷰 안에서 돌고,
// 파일·네트워크·브라우저는 주입받은 네이티브 연결로만 접근한다.
import { BUREAU_PLATFORMS, bureauItems, bureauLogin, bureauPlatformStatus, bureauRefresh, bureauSelected, bureauState, isBureauPlatform, setBureauSelected } from './bureau.ts'
import { createStore, type InboxStore } from './core/store.ts'
import { displayText, queryInbox, sourceUrl } from './query.ts'
import { createDirectCollector } from './direct/collector.ts'
import { isDirectPlatform } from './direct/platforms.ts'
import type {
  InboxConnectResult,
  InboxItem,
  InboxQuery,
  InboxReplyResult,
  InboxReplyTarget,
  InboxResult
} from './shared.ts'
import { REPLY_MAX, ReplyError } from './direct/babe-reply.ts'
import { canReply, type ReplyItem } from './direct/replies.ts'
import {
  catalogFrom,
  emptyCatalog,
  hasUnknownWork,
  platformKey,
  rememberCatalog,
  safeImage,
  worksNeedingImage,
  type PlatformImages,
  type WorkCatalog
} from './work-images.ts'
import { edenTargets, emptyReplied, mergeFound, readReplied, type EdenStored, type RepliedRecord } from './replied.ts'
import type { InboxNative } from './native.ts'

type InboxQueryItems = Parameters<typeof hasUnknownWork>[0]

// 썸네일 기준표(베이비챗 작품 이름·이미지). 파일로 남겨 두고 6시간마다 새로 읽는다.
// 기준표에 없는 작품이 알림에 보이면(새 작품) 15분 간격으로 일찍 새로 받는다.
// 실패하면 10분 동안 다시 시도하지 않는다 (베이비챗을 안 쓰는 사람도 조회가 느려지지 않게).
const CATALOG_TTL = 6 * 60 * 60_000
const CATALOG_EARLY = 15 * 60_000
const CATALOG_BACKOFF = 10 * 60_000
// 플랫폼 작품 이미지 캐시. 찾은 이미지는 3일, 없던 작품은 1일 뒤 다시 확인한다.
const FOUND_TTL = 3 * 24 * 60 * 60_000
const MISSING_TTL = 24 * 60 * 60_000
// 에덴 사이트에서 직접 단 답글 확인은 3분에 한 번만 한다.
const REPLIED_EVERY = 3 * 60_000

const DIRECT_MESSAGES: Record<string, string> = {
  BROWSER_NOT_FOUND: '크롬이나 엣지를 찾지 못했어요. 둘 중 하나를 설치한 뒤 다시 눌러주세요.',
  BROWSER_ALREADY_OPEN: '로그인 창이 아직 열려 있어요. 그 창을 닫은 뒤 다시 눌러주세요.',
  BROWSER_START_TIMEOUT: '로그인 창을 열지 못했어요. 잠시 뒤 다시 눌러주세요.',
  ENCRYPTION_UNAVAILABLE:
    '이 PC에서 로그인 정보를 암호화할 수 없어서 저장하지 않았어요. (지금은 Windows에서만 지원해요)',
  UNSUPPORTED_SESSION_STORE: '로그인 정보 파일을 읽지 못했어요. 파일은 그대로 두었어요.',
  CONNECT_IN_PROGRESS: '이미 연결을 확인하고 있어요.',
  CDP_CONNECT_FAILED: '로그인 브라우저에 연결하지 못했어요. 잠시 뒤 다시 눌러주세요.',
  CDP_CONNECT_TIMEOUT: '로그인 브라우저에 연결하지 못했어요. 잠시 뒤 다시 눌러주세요.'
}
/** 오류 코드 뒤에 붙는 세부 내용(": ...")은 떼고 코드로 안내 문구를 찾는다. */
export function directMessage(code: string): string {
  const key = code.split(':')[0].trim()
  return DIRECT_MESSAGES[key] || '로그인 정보를 처리하지 못했어요. (' + code.slice(0, 160) + ')'
}

const REPLY_MESSAGES: Record<string, string> = {
  LOGIN_REQUIRED: '이 플랫폼 로그인이 풀렸어요. 연결 관리에서 다시 로그인해 주세요.',
  COMMENT_NOT_FOUND: '원래 댓글을 찾지 못했어요. 작성자가 지웠을 수 있어요.',
  OWN_COMMENT: '내가 쓴 댓글이에요. 다른 사람 댓글에만 답글을 달 수 있어요.',
  BAD_CONTENT: `답글은 1자 이상 ${REPLY_MAX}자 이하로 써주세요.`,
  BAD_TARGET: '이 알림에는 원래 댓글 정보가 없어 답글을 달 수 없어요.',
  REPLY_UNSUPPORTED: '이 알림은 아직 앱에서 답글을 달 수 없어요.'
}
export function replyMessage(error: unknown, fallback: string): string {
  const code = error instanceof ReplyError ? error.code : ''
  const status = error instanceof ReplyError && error.status ? ` (${error.status})` : ''
  return REPLY_MESSAGES[code] || `${fallback}${status}. 잠시 뒤 다시 해주세요.`
}

type StoredItem = {
  id: string
  platform: string
  sourceType?: string
  event?: string
  title?: string
  body?: string
  at?: string | null
  actor?: { name?: string | null }
  work?: { id?: string | null; title?: string | null }
  commentId?: string | null
  url?: string | null
}

function toReplyItem(raw: StoredItem): ReplyItem {
  return {
    platform: raw.platform,
    sourceType: String(raw.sourceType || ''),
    event: String(raw.event || ''),
    title: displayText(raw.title || ''),
    body: displayText(raw.body || ''),
    at: raw.at || null,
    actor: { name: raw.actor?.name || null },
    work: { id: raw.work?.id || null },
    commentId: raw.commentId || null,
    url: raw.url || null
  }
}

export interface InboxService {
  start(): Promise<void>
  query(query: InboxQuery): Promise<InboxResult>
  connect(platform: string): Promise<InboxConnectResult>
  disconnect(platform: string): Promise<{ ok: true }>
  select(platform: string, selected: boolean): Promise<{ ok: true }>
  control(enabled: boolean): Promise<{ enabled: boolean }>
  setInterval(
    minutes: number
  ): Promise<{ intervalMinutes: number; collecting: boolean; nextCollectionAt: string | null }>
  /** 알림 원문의 https 주소. 열 수 없는 주소면 오류를 던진다. */
  sourceUrl(id: string): Promise<string>
  /** 보내기 전에 답글을 달 원래 댓글을 찾아 보여준다. */
  previewReply(id: string): Promise<InboxReplyTarget>
  /** 알림이 가리키는 원래 댓글에 답글을 단다. */
  reply(id: string, content: string): Promise<InboxReplyResult>
  /** 지금 바로 한 번 수집한다 (수집 주기와 무관하게 연결된 플랫폼을 모두 읽는다). */
  collectNow(): Promise<void>
  close(): Promise<void>
}

export function createInboxService(options: {
  native: InboxNative
  version: string
  origin?: string | null
  captureScript: string
}): InboxService {
  const { native } = options
  let store: InboxStore | null = null
  let direct: ReturnType<typeof createDirectCollector> | null = null
  let starting: Promise<void> | null = null
  let error: string | null = null

  const readJson = async (name: string): Promise<unknown> => {
    const raw = await native.readFile(name)
    return raw === null ? null : JSON.parse(raw)
  }
  const writeJson = (name: string, value: unknown): Promise<void> =>
    native.writeFile(name, JSON.stringify(value)).catch(() => undefined)

  // --- 썸네일 기준표 ---
  let catalog: WorkCatalog = emptyCatalog()
  let catalogLoaded = false
  let catalogRefresh: Promise<void> | null = null
  let catalogFailedAt = 0
  function refreshCatalog(): Promise<void> | null {
    if (!direct || catalogRefresh || Date.now() - catalogFailedAt < CATALOG_BACKOFF) return catalogRefresh
    catalogRefresh = direct
      .babeWorks()
      .then(async (list) => {
        // 작품이 0개인 응답도 정상일 수 있다(새 계정). 그대로 받아 두고 시각만 갱신한다.
        catalog = catalogFrom(list)
        await writeJson('babe-works.json', catalog)
      })
      .catch(() => {
        catalogFailedAt = Date.now()
      })
      .finally(() => {
        catalogRefresh = null
      })
    return catalogRefresh
  }
  async function workCatalog(): Promise<WorkCatalog> {
    if (!catalogLoaded) {
      catalogLoaded = true
      try {
        const saved = (await readJson('babe-works.json')) as WorkCatalog | null
        if (saved && typeof saved.byName === 'object' && typeof saved.byId === 'object') {
          catalog = saved
          rememberCatalog(saved)
        }
      } catch {
        // 처음이거나 손상된 파일이면 새로 받는다.
      }
    }
    const age = catalog.fetchedAt ? Date.now() - Date.parse(catalog.fetchedAt) : Infinity
    if (age > CATALOG_TTL) {
      const run = refreshCatalog()
      // 첫 조회는 기준표를 받을 때까지 잠깐 기다린다. 이후엔 이전 표로 바로 답한다.
      if (!catalog.fetchedAt && run) await run
    }
    return catalog
  }
  function noticeUnknownWorks(items: InboxQueryItems): void {
    const age = catalog.fetchedAt ? Date.now() - Date.parse(catalog.fetchedAt) : Infinity
    if (age > CATALOG_EARLY && hasUnknownWork(items, catalog)) void refreshCatalog()
  }

  // --- 플랫폼 작품 이미지 캐시: 뒤에서 한 번에 최대 60개, 동시에 3개씩 채운다 ---
  let platformImages: Record<string, { url: string | null; at: string }> = {}
  let platformLoaded = false
  let filling: Promise<void> | null = null
  async function loadPlatformImages(): Promise<void> {
    if (platformLoaded) return
    platformLoaded = true
    try {
      const saved = (await readJson('work-thumbs.json')) as typeof platformImages | null
      if (saved && typeof saved === 'object') {
        platformImages = saved
        for (const entry of Object.values(saved)) if (entry?.url) safeImage(entry.url)
      }
    } catch {
      // 처음이면 비어 있다.
    }
  }
  const platformImageMap = (): PlatformImages =>
    Object.fromEntries(Object.entries(platformImages).map(([k, e]) => [k, e.url]))
  function stale(key: string): boolean {
    const entry = platformImages[key]
    if (!entry) return true
    return Date.now() - Date.parse(entry.at) > (entry.url ? FOUND_TTL : MISSING_TTL)
  }
  function fillPlatformImages(items: InboxQueryItems): boolean {
    if (filling || !direct) return !!filling
    const todo = worksNeedingImage(items, catalog)
      .filter((w) => stale(platformKey(w.platform, w.workId)))
      .slice(0, 60)
    if (!todo.length) return false
    const collector = direct
    filling = (async () => {
      const queue = [...todo]
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          for (let w = queue.shift(); w; w = queue.shift()) {
            const key = platformKey(w.platform, w.workId)
            try {
              const url = await collector.workImage(w.platform, w.workId)
              if (url) safeImage(url)
              platformImages[key] = { url, at: new Date().toISOString() }
            } catch {
              // 로그인 만료·네트워크 오류는 기록하지 않고 다음 조회 때 다시 시도한다.
            }
          }
        })
      )
      await writeJson('work-thumbs.json', platformImages)
    })().finally(() => {
      filling = null
    })
    return true
  }

  // --- 내가 단 답글 기록 ---
  let replied: RepliedRecord = emptyReplied()
  let repliedLoaded = false
  let repliedChecking: Promise<void> | null = null
  let repliedCheckedAt = 0
  async function loadReplied(): Promise<void> {
    if (repliedLoaded) return
    repliedLoaded = true
    try {
      replied = readReplied(await readJson('replied.json'))
    } catch {
      // 처음이면 비어 있다.
    }
  }
  const saveReplied = (): Promise<void> => writeJson('replied.json', replied)
  function checkEdenReplies(items: EdenStored[]): boolean {
    if (repliedChecking) return true
    if (!direct || Date.now() - repliedCheckedAt < REPLIED_EVERY) return false
    const full = !replied.edenFullAt
    const targets = edenTargets(items, replied, full)
    repliedCheckedAt = Date.now()
    if (!targets.length) return false
    const collector = direct
    repliedChecking = (async () => {
      try {
        const found = await collector.edenReplies(targets.map((t) => t.commentId))
        mergeFound(replied, targets, found)
        if (full) replied.edenFullAt = new Date().toISOString()
        await saveReplied()
      } catch {
        // 에덴 연결이 없거나 로그인이 풀렸으면 조용히 넘어가고 10분 뒤 다시 본다.
        repliedCheckedAt = Date.now() + 7 * 60_000
      }
    })().finally(() => {
      repliedChecking = null
    })
    return true
  }

  function start(): Promise<void> {
    if (!starting)
      starting = createStore({
        read: () => native.readFile('inbox.json'),
        write: (data) => native.writeFile('inbox.json', data)
      })
        .then((value) => {
          store = value
          direct = createDirectCollector({
            native,
            store: value,
            version: options.version,
            origin: options.origin,
            captureScript: options.captureScript
          })
          direct.start()
        })
        .catch(() => {
          error = '알림 저장소를 열지 못했어요. 기존 파일은 그대로 보존돼요.'
        })
    return starting
  }
  async function ready(): Promise<InboxStore> {
    await start()
    if (!store) throw new Error(error || '알림 수집기를 시작하지 못했어요.')
    return store
  }

  async function replyItem(id: string): Promise<ReplyItem> {
    const s = await ready()
    if (!direct) throw new ReplyError('LOGIN_REQUIRED')
    const raw = (await s.view()).items.find((x) => x.id === id) as StoredItem | undefined
    if (!raw) throw new ReplyError('COMMENT_NOT_FOUND')
    const item = toReplyItem(raw)
    if (!canReply(item)) throw new ReplyError('REPLY_UNSUPPORTED')
    return item
  }

  return {
    start,
    async query(query) {
      await start()
      if (!store)
        return {
          ...queryInbox({ enabled: false, mode: 'direct-api', collector: null, platforms: {}, items: [] }),
          available: false,
          error
        }
      const stored = await store.view()
      // 우마이 · 챗플은 부서장 메신저가 읽어 둔 댓글을 같은 목록에 끼워 넣는다
      const bureau = await bureauState()
      const view = {
        ...stored,
        selection: {
          ...stored.selection,
          ...Object.fromEntries(BUREAU_PLATFORMS.map((p) => [p, bureauSelected(p)]))
        },
        platforms: {
          ...stored.platforms,
          ...Object.fromEntries(BUREAU_PLATFORMS.map((p) => [p, bureauPlatformStatus(bureau, p)]))
        },
        items: [...stored.items, ...bureauItems(bureau)].sort(
          (a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0)
        )
      }
      await loadPlatformImages()
      await loadReplied()
      const result = queryInbox(view, query, Date.now(), await workCatalog(), platformImageMap(), replied.items)
      noticeUnknownWorks(view.items)
      result.thumbnailsPending = fillPlatformImages(view.items)
      result.repliesPending = checkEdenReplies(view.items as EdenStored[])
      const withBureau = {
        ...result,
        platforms: result.platforms.map((p) =>
          isBureauPlatform(p.id)
            ? { ...p, appConnected: bureauPlatformStatus(bureau, p.id).connected, connected: bureauPlatformStatus(bureau, p.id).connected }
            : p
        )
      }
      if (!direct) return withBureau
      const status = await direct.status()
      return {
        ...withBureau,
        directError: status.error ? directMessage(status.error) : null,
        platforms: withBureau.platforms.map((p) => {
          const own = isDirectPlatform(p.id) ? status.platforms[p.id] : undefined
          return own
            ? {
                ...p,
                appConnected: own.connected,
                awaitingLogin: own.awaitingLogin,
                loginWindowOpen: own.windowOpen,
                connecting: own.connecting
              }
            : p
        })
      }
    },
    async connect(platform) {
      if (isBureauPlatform(platform)) {
        try {
          return { state: 'login-required', message: await bureauLogin(platform) }
        } catch (failure) {
          return { state: 'error', message: '로그인 창을 못 열었어요. ' + String((failure as Error)?.message || '').slice(0, 120) }
        }
      }
      await ready()
      if (!direct || !isDirectPlatform(platform)) throw new Error('Invalid platform')
      const result = await direct.connect(platform)
      if (result.state === 'connected')
        return {
          state: 'connected',
          message: result.detail
            ? '연결했지만 첫 수집에서 오류가 났어요. ' + result.detail.slice(0, 200)
            : '연결했어요. 이제 앱이 직접 알림을 모아요.'
        }
      if (result.state === 'login-required')
        return {
          state: 'login-required',
          message: '로그인 창을 열었어요. 로그인한 뒤 그 창을 닫으면 알아서 연결돼요.'
        }
      return { state: 'error', message: directMessage(result.detail || 'UNKNOWN') }
    },
    async disconnect(platform) {
      if (isBureauPlatform(platform)) {
        setBureauSelected(platform, false)
        return { ok: true }
      }
      await ready()
      if (!direct || !isDirectPlatform(platform)) throw new Error('Invalid platform')
      await direct.disconnect(platform)
      return { ok: true }
    },
    async select(platform, selected) {
      if (typeof selected !== 'boolean') throw new Error('Invalid selection')
      if (isBureauPlatform(platform)) {
        setBureauSelected(platform, selected)
        return { ok: true }
      }
      await (await ready()).select(platform, selected)
      return { ok: true }
    },
    async control(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('Invalid control')
      return (await ready()).control(enabled)
    },
    async setInterval(minutes) {
      return (await ready()).setInterval(minutes)
    },
    async sourceUrl(id) {
      if (id.startsWith('bureau:')) {
        const found = bureauItems(await bureauState()).find((entry) => entry.id === id)
        if (found?.url) return found.url
        throw new Error('알림을 찾을 수 없어요.')
      }
      const item = (await (await ready()).view()).items.find((entry) => entry.id === id)
      if (!item) throw new Error('알림을 찾을 수 없어요.')
      return sourceUrl(item as InboxItem)
    },
    async previewReply(id) {
      try {
        const item = await replyItem(id)
        const target = await direct!.resolveReply(item.platform as never, item)
        return { ok: true, message: '', author: target.author, content: target.content, at: target.at }
      } catch (failure) {
        return { ok: false, message: replyMessage(failure, '원래 댓글을 불러오지 못했어요') }
      }
    },
    async reply(id, content) {
      try {
        const item = await replyItem(id)
        await direct!.reply(item.platform as never, item, content)
        await loadReplied()
        replied.items[id] = { at: new Date().toISOString(), content: content.trim(), via: 'app' }
        await saveReplied()
        return { ok: true, message: '답글을 달았어요.' }
      } catch (failure) {
        return { ok: false, message: replyMessage(failure, '답글을 달지 못했어요') }
      }
    },
    async collectNow() {
      void bureauRefresh()
      await ready()
      await direct?.collectAll()
    },
    async close() {
      if (starting) await starting
      if (direct) await direct.stop()
    }
  }
}
