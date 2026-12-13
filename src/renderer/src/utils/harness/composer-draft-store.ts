/**
 * Composer draft persistence (renderer side).
 *
 * Why: the composer text lived only in React state (plus an in-memory per-topic session cache);
 * closing/crashing the app lost whatever the user typed but not sent.
 *
 * Storage: the **main process** owns the durable copy (`userData/composer-drafts.json`, atomic
 * write). localStorage is kept only as a migration/fallback mirror: a GUI test proved Chromium can
 * lose localStorage writes on a forced kill (batched LevelDB commits), so it cannot be the source of
 * truth for crash recovery.
 *
 * Rules:
 * - one entry per topic id plus one `blank` entry for a new session with no topic row yet;
 * - the main-process write is debounced (typing must not hammer the disk), but clearing after a
 *   send is immediate;
 * - a 5s fallback flush bounds the loss window for a forced kill;
 * - bounded: newest 100 entries, 200k chars per draft, 30 days.
 *
 * Storage and backend are injectable so the Node regression suite can run without a DOM/Electron.
 */

const STORAGE_KEY = 'rytenbench.composer-drafts.v1'
const MAX_TEXT_CHARS = 200_000
const MAX_TOPICS = 100
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const SAVE_DEBOUNCE_MS = 400
const FALLBACK_FLUSH_MS = 5_000

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** Durable backend (main process IPC in production). */
export interface DraftBackend {
  get(key: string): Promise<string>
  set(key: string, text: string): Promise<unknown>
  clear(key: string): Promise<unknown>
}

interface DraftEntry {
  text: string
  updatedAt: number
}

interface DraftFile {
  version: 1
  drafts: Record<string, DraftEntry>
}

let storage: StorageLike | null | undefined
let backend: DraftBackend | null | undefined
let loaded = false
let drafts: Record<string, DraftEntry> = {}
let timer: ReturnType<typeof setTimeout> | null = null
let fallbackTimer: ReturnType<typeof setInterval> | null = null
/** Keys changed since the last flush (debounced writes only touch these) */
const dirtyKeys = new Set<string>()

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

function defaultBackend(): DraftBackend | null {
  try {
    // The preload exposes system-level harness channels through `api.system.invoke`; this module is
    // also loaded in Node tests where that bridge does not exist.
    const api = (globalThis as {
      api?: { system?: { invoke?: (channel: string, ...args: unknown[]) => Promise<unknown> } }
    }).api
    const system = api?.system
    if (!system || typeof system.invoke !== 'function') return null
    const invoke = system.invoke
    return {
      get: (key) => invoke('harness:harness-composer-draft-get', key) as Promise<string>,
      set: (key, text) => invoke('harness:harness-composer-draft-set', key, text),
      clear: (key) => invoke('harness:harness-composer-draft-clear', key)
    }
  } catch {
    return null
  }
}

function currentStorage(): StorageLike | null {
  if (storage === undefined) storage = defaultStorage()
  return storage
}

function currentBackend(): DraftBackend | null {
  if (backend === undefined) backend = defaultBackend()
  return backend
}

function ensureLoadedFromMirror(): void {
  if (loaded) return
  loaded = true
  const target = currentStorage()
  if (!target) return
  try {
    const raw = target.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<DraftFile> | null
    if (!parsed || parsed.version !== 1 || !parsed.drafts) return
    const now = Date.now()
    const kept: Record<string, DraftEntry> = {}
    for (const [key, value] of Object.entries(parsed.drafts)) {
      if (!value || typeof value.text !== 'string' || !value.text.trim()) continue
      if (!(Number(value.updatedAt) > now - MAX_AGE_MS)) continue
      if (value.text.length > MAX_TEXT_CHARS) continue
      kept[key] = { text: value.text, updatedAt: Number(value.updatedAt) || now }
    }
    prune(kept)
    drafts = kept
  } catch {
    drafts = {}
  }
}

/** Keep only the newest {@link MAX_TOPICS} entries (mutates `map`). */
function prune(map: Record<string, DraftEntry>): void {
  const entries = Object.entries(map)
  if (entries.length <= MAX_TOPICS) return
  entries.sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  const dropCount = entries.length - MAX_TOPICS
  for (let index = 0; index < dropCount; index += 1) delete map[entries[index][0]]
}

function writeMirror(): void {
  const target = currentStorage()
  if (!target) return
  try {
    target.setItem(STORAGE_KEY, JSON.stringify({ version: 1, drafts } satisfies DraftFile))
  } catch {
    // Quota exceeded: the main-process copy is authoritative; shrink the mirror and retry once.
    const entries = Object.entries(drafts).sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    const reduced = Object.fromEntries(entries.slice(0, Math.max(0, Math.floor(entries.length / 2))))
    try {
      target.setItem(STORAGE_KEY, JSON.stringify({ version: 1, drafts: reduced } satisfies DraftFile))
      drafts = reduced
    } catch {
      // Keep memory drafts; persistence degradation is not worth breaking the composer.
    }
  }
}

/** Push the dirty keys to the durable backend and refresh the mirror. */
function flushKeys(): void {
  if (fallbackTimer) {
    clearInterval(fallbackTimer)
    fallbackTimer = null
  }
  const keys = [...dirtyKeys]
  dirtyKeys.clear()
  writeMirror()
  const target = currentBackend()
  if (!target) return
  for (const key of keys) {
    const entry = drafts[key]
    const operation = entry ? target.set(key, entry.text) : target.clear(key)
    void Promise.resolve(operation).catch(() => {
      // A failed backend write must not break sending; the mirror still has the text.
    })
  }
}

function scheduleFlush(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    flushKeys()
  }, SAVE_DEBOUNCE_MS)
  if (!fallbackTimer) {
    fallbackTimer = setInterval(() => {
      if (timer) {
        clearTimeout(timer)
        timer = null
        flushKeys()
      }
    }, FALLBACK_FLUSH_MS)
  }
}

function saveKey(key: string, text: string): void {
  ensureLoadedFromMirror()
  if (!text.trim()) {
    if (!(key in drafts)) return
    delete drafts[key]
    dirtyKeys.add(key)
    scheduleFlush()
    return
  }
  // Re-insert so the recency order is well-defined even within the same millisecond.
  if (key in drafts) delete drafts[key]
  drafts[key] = {
    text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text,
    updatedAt: Date.now()
  }
  prune(drafts)
  dirtyKeys.add(key)
  scheduleFlush()
}

function memoryKey(key: string): string {
  ensureLoadedFromMirror()
  return drafts[key]?.text ?? ''
}

function dropKey(key: string): void {
  ensureLoadedFromMirror()
  if (!(key in drafts)) return
  delete drafts[key]
  dirtyKeys.add(key)
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  flushKeys()
}

function readMirrorRaw(key: string): string {
  // The mirror may hold text the main process never received (older build / failed backend write).
  ensureLoadedFromMirror()
  return drafts[key]?.text ?? ''
}

/**
 * Read a draft: durable backend first, then the in-memory/localStorage mirror. A mirror-only value
 * is pushed to the backend in the background so the next restart is consistent.
 */
async function readKey(key: string): Promise<string> {
  ensureLoadedFromMirror()
  const target = currentBackend()
  if (target) {
    try {
      const durable = await target.get(key)
      if (durable) {
        if (memoryKey(key) !== durable) {
          drafts[key] = { text: durable, updatedAt: Date.now() }
          writeMirror()
        }
        return durable
      }
    } catch {
      // fall through to the mirror
    }
  }
  const fromMirror = readMirrorRaw(key)
  if (fromMirror && target) {
    void Promise.resolve(target.set(key, fromMirror)).catch(() => {})
  }
  return fromMirror
}

/** Save (or clear, when blank) the draft of one topic. Debounced durable write. */
export function saveDraft(topicId: number, text: string): void {
  if (!Number.isInteger(topicId) || topicId <= 0) return
  saveKey(`topic:${topicId}`, text)
}

/** Draft of one topic ('' when it has none). */
export async function loadDraft(topicId: number): Promise<string> {
  if (!Number.isInteger(topicId) || topicId <= 0) return ''
  return await readKey(`topic:${topicId}`)
}

/** Drop a topic's draft immediately (called right after a successful send). */
export function clearDraft(topicId: number): void {
  if (!Number.isInteger(topicId) || topicId <= 0) return
  dropKey(`topic:${topicId}`)
}

/** Key for the composer of a brand-new session that has no topic row yet. */
const BLANK_DRAFT_KEY = 'blank'

/** Persist the composer of a blank session (no topic id yet). */
export function saveBlankDraft(text: string): void {
  saveKey(BLANK_DRAFT_KEY, text)
}

/** Draft of the blank session ('' when none). */
export async function loadBlankDraft(): Promise<string> {
  return await readKey(BLANK_DRAFT_KEY)
}

/** Drop the blank-session draft (the first send created a real topic). */
export function clearBlankDraft(): void {
  dropKey(BLANK_DRAFT_KEY)
}

/** Flush pending debounced writes (used on unmount / tests). */
export function flushDrafts(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
    flushKeys()
  }
}

/** Test hook: reset module state with injectable storage/backend. */
export function setDraftPersistenceForTests(options: {
  storage?: StorageLike | null
  backend?: DraftBackend | null
}): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
  if (fallbackTimer) {
    clearInterval(fallbackTimer)
    fallbackTimer = null
  }
  dirtyKeys.clear()
  storage = options.storage ?? null
  backend = options.backend ?? null
  loaded = false
  drafts = {}
}
