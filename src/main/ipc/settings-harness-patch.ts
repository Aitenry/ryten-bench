import type { HarnessSettings } from '../types/settings'

/**
 * Reduce a validated harness patch to **only the fields the caller actually sent**.
 *
 * Why this exists: the settings handler used to write `nextHarness` (the whole current object merged
 * with the patch). That snapshot can be stale by the time validation/migration finishes: a
 * concurrent update that changed `activeMode` / another content slot gets overwritten by the old
 * value from this snapshot. The observed symptom is a stale `activeMode: "plugin"` surviving a work
 * conversation selection, so the next launch restores plugin content.
 *
 * Validation can still rewrite the two trusted fields (`workspacePath` falls back to the previous
 * value, `activeWorkspaceId` falls back when the row is missing), so those values are copied from
 * the validated object. Everything else stays exactly as the caller sent it, which lets the main
 * handler merge against the **latest** stored harness at write time.
 */
export function harnessPatchToPersist(
  patch: Partial<HarnessSettings>,
  validated: HarnessSettings
): Partial<HarnessSettings> {
  const next: Partial<HarnessSettings> = { ...patch }
  if ('workspacePath' in patch) next.workspacePath = validated.workspacePath
  if ('activeWorkspaceId' in patch) next.activeWorkspaceId = validated.activeWorkspaceId
  return next
}
