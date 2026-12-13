/**
 * Disk persistence for the interjection queue (main process side).
 *
 * One JSON file under `<userData>/harness-queue.json`, written atomically (tmp + rename) after every
 * queue change and restored once during IPC registration. The pure format/size logic lives in
 * `queue-persistence-core.ts` so it can be unit-tested without Electron.
 *
 * Scope: queue entries only (text + attachment references). The composer draft is a renderer
 * concern and is persisted separately (renderer utils/harness/composer-draft-store.ts).
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import logger from 'electron-log'
import { harnessQueue } from './queue-store'
import { parseQueueFile, serializeQueueFile } from './queue-persistence-core'

/** File name under the Electron userData directory */
export const QUEUE_STORAGE_FILE = 'harness-queue.json'

/** Absolute path of the queue file (resolved lazily: userData is only final after app ready) */
export function queueStoragePath(): string {
  return join(app.getPath('userData'), QUEUE_STORAGE_FILE)
}

/** Last persistence error text: prevents a failing disk from spamming the log on every keystroke */
let lastPersistError: string | null = null

/**
 * Persist the current queue snapshot. Never throws: a queue write failure must not break sending.
 * Called on every queue change (enqueue / remove / update / restore / drain); the file is small, so
 * a synchronous atomic write keeps the "crash right after typing" window at zero.
 */
export function persistQueueNow(): void {
  try {
    const result = serializeQueueFile(harnessQueue.snapshotAll())
    if (!result) {
      logger.warn('[HarnessQueue] Queue is too large to persist; keeping the previous queue file')
      return
    }
    if (result.dropped > 0 || result.droppedImages) {
      logger.warn(
        `[HarnessQueue] Persisted the queue with ${result.dropped} dropped entr(ies) and ` +
          `${result.droppedImages ? 'dropped image payloads' : 'no dropped images'} (size cap)`
      )
    }
    const file = queueStoragePath()
    mkdirSync(dirname(file), { recursive: true })
    const temporary = `${file}.tmp`
    writeFileSync(temporary, result.text, 'utf8')
    renameSync(temporary, file)
    lastPersistError = null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (message !== lastPersistError) {
      lastPersistError = message
      logger.warn('[HarnessQueue] Failed to persist the queue:', err)
    }
  }
}

/**
 * Restore the queue persisted by a previous run.
 *
 * Returns the number of restored entries. A corrupt file is renamed aside (never blocks startup) and
 * an empty result is simply "nothing to restore".
 */
export function restoreQueueFromDisk(): number {
  const file = queueStoragePath()
  if (!existsSync(file)) return 0
  try {
    const items = parseQueueFile(readFileSync(file, 'utf8'))
    return harnessQueue.restore(items)
  } catch (err) {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`)
    } catch {
      // A read-only userData is not a reason to fail startup; the queue falls back to memory.
    }
    logger.warn('[HarnessQueue] Failed to restore the persisted queue:', err)
    return 0
  }
}
