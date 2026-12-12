import { settingsStore } from '../../context'
import { mainFormat } from '../../i18n'
import { getFsToolTexts } from '../../i18n/tool-results-fs'
import { getRunCodeTexts } from '../../i18n/tool-results-run-code'
import { getTerminalToolTexts } from '../../i18n/tool-results-terminal'
import type { HarnessSettings } from '../../types/settings'
import { permissionGate, type GateTexts, type ReasonTextContext } from './permission-gate'
import {
  APPROVAL_REJECTED,
  APPROVAL_UNAVAILABLE,
  DEFAULT_PERMISSION_MODE,
  ESCALATION_HINT,
  ESCALATION_UNAVAILABLE,
  denyMarker,
  normalizeMode,
  reconcileAccountTopicPermissions,
  type DenyReason,
  type EscalationError,
  type PermissionMode,
  type TopicPermissionConfigPort
} from './permission'

/**
 * **Persistence and wiring** for permission modes (the `permissions` key of electron-store plus
 * gate wiring).
 *
 * Why modes are not in the database: the mode is a session-level switch for "how this session
 * runs", not conversation content; keeping it in a separate top-level electron-store key (the
 * same approach as `mainAgent` / `mcp`) avoids a drizzle migration, and a leftover small record
 * after a topic is deleted does no harm. Shape:
 *
 * ```json
 * { "permissions": { "defaultMode": "workspace-write", "byTopic": { "12": "read-only" } } }
 * ```
 *
 * Two layers:
 * - `defaultMode`: the mode for **newly created** topics (the default permission mode in the
 *   settings page's "Agent" section);
 * - `byTopic[topicId]`: the current topic's choice (selector at the bottom-left of the input
 *   box); the default at that time is used when there is no record.
 *
 * This file is also the gate's **wiring point**: mode source, workspace root, and UI-language
 * texts are all injected here, so permission-gate.ts itself does not need to know electron /
 * i18n (which is why offline regression can run).
 */

/** Persisted shape (dirty data is normalized on read, never throws) */
export interface PermissionsConfig {
  defaultMode: PermissionMode
  /** Topic id (string keys; electron-store JSON object keys can only be strings) → mode */
  byTopic: Record<string, PermissionMode>
}

/** Reads (with normalization): any dirty value falls back to the default mode */
export function readPermissionsConfig(): PermissionsConfig {
  const raw = settingsStore.get('permissions') as Partial<PermissionsConfig> | undefined
  const byTopic: Record<string, PermissionMode> = {}
  const source = raw?.byTopic
  if (source && typeof source === 'object') {
    for (const [key, value] of Object.entries(source)) {
      if (/^\d+$/.test(key)) byTopic[key] = normalizeMode(value)
    }
  }
  return { defaultMode: normalizeMode(raw?.defaultMode), byTopic }
}

/** Writes (merge-style: only overwrites the provided fields) */
function writePermissionsConfig(patch: Partial<PermissionsConfig>): PermissionsConfig {
  const next = { ...readPermissionsConfig(), ...patch }
  settingsStore.set('permissions', next)
  return next
}

/** Current mode of a topic (no topic record = use the default; new topics therefore follow the "new session default") */
export function permissionModeOf(topicId: number): PermissionMode {
  const config = readPermissionsConfig()
  if (topicId > 0) {
    const scoped = config.byTopic[String(topicId)]
    if (scoped) return scoped
  }
  return config.defaultMode
}

/** Full state needed by the frontend (current mode + new-session default) */
export function permissionStateFor(topicId?: number | null): {
  topicId: number
  mode: PermissionMode
  defaultMode: PermissionMode
} {
  const config = readPermissionsConfig()
  const id = typeof topicId === 'number' && topicId > 0 ? topicId : 0
  return {
    topicId: id,
    mode: id > 0 ? (config.byTopic[String(id)] ?? config.defaultMode) : config.defaultMode,
    defaultMode: config.defaultMode
  }
}

/** Switches the current topic's mode (writes the topic scope, leaving the new-session default untouched) */
export function setTopicPermissionMode(topicId: number, mode: PermissionMode): PermissionMode {
  if (!(topicId > 0)) return readPermissionsConfig().defaultMode
  const config = readPermissionsConfig()
  const next = { ...config.byTopic, [String(topicId)]: normalizeMode(mode) }
  writePermissionsConfig({ byTopic: next })
  return normalizeMode(mode)
}

/** Switches the "new session default" mode (settings page; does not affect existing topics) */
export function setDefaultPermissionMode(mode: PermissionMode): PermissionMode {
  const next = writePermissionsConfig({ defaultMode: normalizeMode(mode) })
  return next.defaultMode
}

/* ────────────────────────── Account-switch reconciliation ────────────────────────── */

/**
 * Persistence port for the pure reconciliation provider in permission.ts. Kept here so the pure
 * logic stays offline-testable while electron-store remains a wiring detail.
 */
const PERMISSION_CONFIG_PORT: TopicPermissionConfigPort = {
  read: () => readPermissionsConfig(),
  write: (config) => {
    writePermissionsConfig(config)
  }
}

/**
 * Reconciles the per-topic permission modes after an in-place account data-space switch.
 *
 * `byTopic` is keyed by numeric topic ids that are a **per-account database serial** (a fresh
 * account restarts them at 1): keeping the map would let the new account's conversation silently
 * inherit the previous account's mode — including `danger-full-access` without the mode-switch risk
 * confirmation (COMBO-04). The machine-level default mode is a user preference and is kept.
 * Escalation credentials from the outgoing account are cleared as well.
 *
 * @returns the number of cleared per-topic overrides (0 = nothing was stored)
 */
export function reconcilePermissionsAfterAccountSwitch(): number {
  const cleared = reconcileAccountTopicPermissions(PERMISSION_CONFIG_PORT)
  permissionGate.reset()
  return cleared
}

/* ────────────────────────── Text wiring ────────────────────────── */

/** The localized mode-name fields shared by the run_code / terminal text trees */
interface ModeLabels {
  modeReadOnly: string
  modeWorkspace: string
  modeDanger: string
}

/** Localized permission-mode name for a tool text tree */
function modeLabelOf(labels: ModeLabels, mode: PermissionMode): string {
  if (mode === 'read-only') return labels.modeReadOnly
  if (mode === 'workspace-write') return labels.modeWorkspace
  return labels.modeDanger
}

/**
 * Refusal body for the tools the tool layer restricts to `danger-full-access` (COMBO-02).
 *
 * Reuses the tool layer's own localized refusal text, so the policy plane and the tool plane state
 * the same rule in the same words (the old `write` classification allowed the call silently and the
 * model only saw the tool's later refusal — two different contracts).
 */
function dangerOnlyText(toolName?: string, mode?: PermissionMode): string {
  const effectiveMode = normalizeMode(mode)
  if (toolName === 'run_code') {
    const texts = getRunCodeTexts()
    return mainFormat(texts.denied, { mode: modeLabelOf(texts, effectiveMode) })
  }
  if (toolName === 'terminal_open' || toolName === 'terminal_send') {
    const texts = getTerminalToolTexts()
    return mainFormat(texts.denied, { mode: modeLabelOf(texts, effectiveMode) })
  }
  // A tool newly added to the shared danger-only list must get its localized wording here; keep a
  // readable English fallback instead of ever showing a raw reason code.
  return `${toolName ?? 'This tool'} is only available in the "danger-full-access" permission mode.`
}

/** Looks up the localized explanation by reason code (shared by the model-visible denial text and the dialog reason) */
function reasonText(code: DenyReason, evidence?: string, context?: ReasonTextContext): string {
  const tr = getFsToolTexts().sandbox
  switch (code) {
    case 'read-only-write':
      return tr.reason.readOnlyWrite
    case 'read-only-exec':
      return evidence ? mainFormat(tr.reason.readOnlyExec, { evidence }) : tr.reason.readOnlyExec
    case 'read-only-external':
      return tr.reason.readOnlyExternal
    case 'outside-path':
      return mainFormat(tr.reason.outsidePath, { evidence: evidence ?? '' })
    case 'code-exec':
      return tr.reason.codeExec
    case 'danger-only':
      return dangerOnlyText(context?.toolName, context?.mode)
    case 'risky-command':
    default:
      return evidence ? mainFormat(tr.reason.riskyCommand, { evidence }) : tr.reason.riskyCommand
  }
}

/** Explanation when escalation parameters are invalid */
function escalationText(error: EscalationError): string {
  const tr = getFsToolTexts().sandbox.escalation
  switch (error) {
    case 'invalid-mode':
      return tr.invalidMode
    case 'invalid-justification':
      return tr.invalidJustification
    case 'not-wider':
      return tr.notWider
    case 'not-previously-denied':
    default:
      return tr.notPreviouslyDenied
  }
}

/** Gate texts (denial / reason / escalation unavailable): markers are protocol, the body follows the UI language */
const GATE_TEXTS: GateTexts = {
  denial: ({ mode, reason, evidence, detail, toolName }) =>
    `${denyMarker(mode)} ${reasonText(reason, evidence, { toolName, mode })}\n${ESCALATION_HINT}${detail ? `\n(${detail})` : ''}`,
  reason: (code, evidence, context) => reasonText(code, evidence, context),
  escalationUnavailable: (error) => `${ESCALATION_UNAVAILABLE} ${escalationText(error)}`
}

/** Text shown to the user and the model when the user denies or no one answers (also used by the ipc layer and card display) */
export const PERMISSION_APPROVAL_REJECTED = APPROVAL_REJECTED
export const PERMISSION_APPROVAL_UNAVAILABLE = APPROVAL_UNAVAILABLE

/** Whether wiring is complete (idempotent; repeated calls have no side effects) */
let wired = false

/**
 * Wires the gate (called once when the plugin is installed).
 *
 * The workspace root comes from "the current workspace in settings" — that is the cwd of
 * `execute`, and out-of-bounds checks must use the same value as the working directory actually
 * used to run commands.
 */
export function wirePermissionGate(): void {
  if (wired) return
  wired = true
  permissionGate.setModeSource((topicId) => permissionModeOf(topicId))
  permissionGate.setWorkspaceRootSource(() => {
    const settings = settingsStore.get('harness') as HarnessSettings | undefined
    return settings?.workspacePath || undefined
  })
  permissionGate.setTexts(GATE_TEXTS)
}

/** Re-exports the default mode constant (used to initialize the settings page) */
export { DEFAULT_PERMISSION_MODE }
