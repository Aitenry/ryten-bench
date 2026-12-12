/**
 * One-time runtime wiring for the harness IPC domain (P2 seam).
 *
 * These calls inject the real logger / store-backed tier source into pure modules that must stay
 * electron-free (queue state machine, sandbox layer, permission store). They run once before any
 * handler, so keeping them out of the registrar makes the initialization order explicit.
 */
import logger from 'electron-log'
import { wirePermissionGate } from '../../runtime/harness/permission-store'
import { setHarnessQueueLogger } from '../../services/harness/queue-store'
import { setSandboxLogger } from '../../sandbox/log'

/** Inject the main-process logger and tier source into the pure harness modules. */
export function wireHarnessRuntime(): void {
  // Permission gate: tier source (electron-store) + workspace root + UI-language text.
  wirePermissionGate()
  // The queue is a pure state machine; the log sink is injected here.
  setHarnessQueueLogger(logger)
  // The sandbox layer must run in plain Node too; logs are injected here.
  setSandboxLogger(logger)
}
