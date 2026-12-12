import { createGuardedStore } from './storage/guarded-electron-store'
import { HarnessSettings } from './types/settings'
import { setActiveWorkspaceIdProvider } from './database/workspace-context'
import { recoverSettingsAtStartup, startSettingsBackupWatcher } from './settings-backup'

// electron-store instance: global settings (shared by the IPC layer and the AI tool layer).
//
// Startup order (PKG-01 / R6-N1):
// 1. self-check settings.json before the store is constructed: a missing/invalid file is restored
//    from settings.backup.json and the invalid file is quarantined (settings-file.ts);
// 2. construct the store through the shared guarded factory as the last-resort fallback: if the
//    pre-flight repair itself fails (read-only/busy profile — the corrupt file cannot be renamed and
//    no backup can be restored), a plain `new Store()` would still throw while parsing settings.json
//    and abort the whole main bundle before any window/log exists. The guarded factory inspects the
//    file once more, quarantines invalid JSON when it can, and lets a file that cannot be moved aside
//    start from defaults via `clearInvalidConfig` instead of crashing. The normal path is unchanged:
//    the pre-flight repair makes the file valid first, so the guard has nothing to do.
export const settingsStartupRecovery = recoverSettingsAtStartup()
export const settingsStore = createGuardedStore<Record<string, unknown>>({ name: 'settings' })
// Refresh the backup in the same directory after every settings change; do one more pass before exit
startSettingsBackupWatcher(settingsStore)

// Global active-workspace reader (shared by the IPC layer and the AI tool layer)
setActiveWorkspaceIdProvider(() => {
  const harness = settingsStore.get('harness') as HarnessSettings | undefined
  return harness?.activeWorkspaceId ?? 0
})

/**
 * Streaming output cancellation controllers, keyed by conversation.
 *
 * One controller used to be kept per renderer window. Opening another conversation and sending a
 * message overwrote it, so pressing stop in one conversation aborted the other conversation's
 * stream (or aborted nothing at all and left the stopped turn running). Topic ids are unique in the
 * active database and at most one turn runs per topic, so the topic is the correct key; a turn that
 * has not created its topic yet (first message) is keyed by its sender until the topic is known.
 * Keying by topic also lets the UI stop a turn started by a scheduled run (different sender).
 */
export const streamAbortControllers = new Map<string, AbortController>()

/** Key for {@link streamAbortControllers}: one running turn per conversation. */
export function streamAbortKey(senderId: number, topicId: number | null | undefined): string {
  return topicId != null && topicId > 0 ? `topic:${topicId}` : `sender:${senderId}`
}
// In-flight conversation streams (must finish persisting data before exit; includes goal auto-continuation rounds)
export const activeHarnessStreams = new Set<Promise<unknown>>()
// The in-progress interruption queue (harnessQueue) belongs to the harness plugin: both the
// implementation and its consumers live in src/main/services/harness/queue-store.ts
// (ipc/harness, ipc/harness-topic); core takes no part, so nothing is re-exported here.
