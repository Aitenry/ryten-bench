/**
 * Desktop pet interaction hub.
 *
 * Single main-process consumer of host events (activity feed, OS-notification requests, power
 * events). It normalises them into `PetSignal`s, applies the pure delivery policy, forwards the
 * reaction to the pet renderer, owns the separate bubble window, and executes allow-listed
 * `PetIntent`s coming back from the pet/bubble.
 */
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { getMainWindow } from '../windows/window-manager'
import { activity } from '../activity'
import type { ActivityItem, ActivitySnapshot } from '../../shared/activity'
import { notificationCenter } from '../notifications'
import type { NotificationRequestEvent } from '../notifications/center'
import { activateNotificationTarget } from '../notifications'
import { mainMessages } from '../i18n'
import { onAppEvent } from '../plugins/app-events'
import {
  APP_EVENT_POWER_RESUME,
  APP_EVENT_POWER_SUSPEND
} from '../plugins/app-hooks'
import { safeSend } from '../safe-send'
import { PET_IPC } from '../../shared/pet'
import {
  sanitizePetIntent,
  resolvePetInteractionPreferences,
  type PetBubble,
  type PetIntent,
  type PetOpenTarget,
  type PetSignal,
  type PetSignalPriority,
  type PetSignalSource
} from '../../shared/pet-interactions'
import { getPetWindow, isPetVisible, readPetSettings } from './index'
import {
  hidePetBubble,
  isPetBubbleSender,
  showPetBubble
} from './bubble-window'
import { PetInteractionPolicy } from './policy'

let initialized = false
let signalSequence = 0
let petSleeping = false
let activeBubblePriority: PetSignalPriority | undefined
let activeBubbleTimer: NodeJS.Timeout | null = null
const policy = new PetInteractionPolicy()

function nextSignalId(): string {
  signalSequence += 1
  return `pet-signal-${Date.now()}-${signalSequence}`
}

function preferences(): ReturnType<typeof resolvePetInteractionPreferences> {
  return resolvePetInteractionPreferences(readPetSettings().interactions)
}

function mainWindowFocused(): boolean {
  const win = getMainWindow()
  return Boolean(win && !win.isDestroyed() && win.isVisible() && win.isFocused())
}

function truncate(text: string, max = 220): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`
}

function toPetTarget(target: NotificationRequestEvent['request']['target']): PetOpenTarget | undefined {
  if (!target) return undefined
  if (target.kind === 'harness-topic') return { kind: 'harness-topic', topicId: target.topicId }
  return { kind: 'plugin-route', pluginId: target.pluginId, path: target.path }
}

function bubbleActions(target: PetOpenTarget | undefined): NonNullable<PetBubble['actions']> {
  const copy = mainMessages().pet.interaction
  const actions: NonNullable<PetBubble['actions']> = []
  if (target) actions.push({ label: copy.open, intent: { type: 'open', target } })
  actions.push({ label: copy.dismiss, intent: { type: 'dismiss', signalId: '' } })
  return actions
}

function makeBubble(
  title: string | undefined,
  text: string,
  target: PetOpenTarget | undefined,
  ttlMs: number
): PetBubble {
  const actions = bubbleActions(target)
  return { ...(title ? { title } : {}), text: truncate(text), ttlMs, actions }
}

function clearActiveBubble(): void {
  if (activeBubbleTimer) {
    clearTimeout(activeBubbleTimer)
    activeBubbleTimer = null
  }
  activeBubblePriority = undefined
}

function deliver(signal: PetSignal): void {
  const pet = getPetWindow()
  if (!pet || !isPetVisible()) return

  const prefs = preferences()
  const now = Date.now()
  const decision = policy.decide(signal, {
    now,
    petVisible: true,
    petSleeping,
    mainWindowFocused: mainWindowFocused(),
    preferences: prefs,
    ...(activeBubblePriority ? { activeBubblePriority } : {})
  })
  if (!decision.animate && !decision.bubble && !decision.wake) return

  const rendererSignal: PetSignal = {
    ...signal,
    animate: decision.animate,
    wake: decision.wake
  }
  safeSend(pet.webContents, PET_IPC.signal, rendererSignal)

  if (decision.bubble && signal.bubble) {
    const target = signal.target
    const actions = bubbleActions(target).map((action) =>
      action.intent.type === 'dismiss'
        ? { label: action.label, intent: { type: 'dismiss', signalId: signal.id } as PetIntent }
        : action
    )
    showPetBubble({
      signalId: signal.id,
      ...(signal.bubble.title ? { title: signal.bubble.title } : {}),
      text: signal.bubble.text,
      ttlMs: signal.bubble.ttlMs ?? prefs.bubbleDurationMs,
      actions
    })
    activeBubblePriority = signal.priority
    if (activeBubbleTimer) clearTimeout(activeBubbleTimer)
    activeBubbleTimer = setTimeout(
      () => clearActiveBubble(),
      signal.bubble.ttlMs ?? prefs.bubbleDurationMs
    )
  }

  policy.markDelivered(signal, now)
}

/* ---------------- Notification adapter ---------------- */

function notificationSignal(event: NotificationRequestEvent): PetSignal {
  const { request, delivered, dedupeKey } = event
  const kind = request.kind
  let source: PetSignalSource = 'notification'
  let priority: PetSignalPriority = 'normal'
  let expression: PetSignal['expression'] = 'curious'
  let action: PetSignal['action'] = 'bounce'
  let target = toPetTarget(request.target)
  let bubbleTitle = request.title
  let bubbleText = request.body

  switch (kind) {
    case 'permission':
    case 'plan-review':
      source = 'notification'
      priority = 'critical'
      expression = 'surprised'
      action = 'jump'
      break
    case 'question':
      source = 'notification'
      priority = 'critical'
      expression = 'curious'
      action = 'bounce'
      break
    case 'turn-complete':
      source = 'assistant'
      priority = 'normal'
      // Completion is a celebration: the sparkle face reads as "done" far more clearly than the
      // neutral happy face. No action on purpose — model actions carry their own expression beats
      // (the nono package's `bounce` forces `happy`), which would hide the face the user asked for.
      expression = 'sparkle'
      action = undefined
      break
    case 'schedule-complete':
      source = 'schedule'
      priority = 'normal'
      expression = 'sparkle'
      action = undefined
      // Always land on the scheduled-task page rather than a chat session: the pet alert is about
      // the task run, and the page is where pause/rerun lives.
      target = { kind: 'schedule' }
      break
    case 'plugin': {
      source = 'plugin'
      priority = 'normal'
      expression = 'curious'
      action = 'bounce'
      target = target ?? { kind: 'activity' }
      break
    }
    default:
      break
  }

  const copy = mainMessages().pet.interaction
  if (!bubbleTitle) bubbleTitle = copy.scheduleTitle
  if (!bubbleText) bubbleText = copy.scheduleBody

  const signal: PetSignal = {
    id: nextSignalId(),
    source,
    kind: `notification-${kind}`,
    priority,
    expression,
    action,
    createdAt: Date.now(),
    dedupeKey: `notification:${dedupeKey}`,
    cooldownMs:
      kind === 'schedule-complete'
        ? 5 * 60_000
        : kind === 'plugin'
          ? 30_000
          : kind === 'turn-complete'
            ? 15_000
            : 8_000,
    ...(priority === 'critical' ? { wake: true } : {}),
    ...(target ? { target } : {}),
    bubble: makeBubble(bubbleTitle, bubbleText, target, preferences().bubbleDurationMs)
  }

  // A notification suppressed because the app is in the foreground is still useful for a subtle
  // pet reaction; the policy will remove the bubble in that case.
  void delivered
  return signal
}

/* ---------------- Activity adapter ---------------- */

interface SeenActivity {
  startedAt: number
  failed: boolean
}

const seenActivities = new Map<string, SeenActivity>()
const runningChats = new Set<string>()
let keepAliveTimer: NodeJS.Timeout | null = null

function sendKeepAlive(): void {
  if (!preferences().assistant) return
  const pet = getPetWindow()
  if (!pet || !isPetVisible()) return
  safeSend(pet.webContents, PET_IPC.signal, {
    id: nextSignalId(),
    source: 'assistant',
    kind: 'activity-keepalive',
    priority: 'ambient',
    expression: 'curious',
    animate: true,
    keepAwake: true,
    // A turn is running, so the pet should be awake and showing it: without this a pet that fell
    // asleep stays asleep for the whole turn and the user sees no reaction at all (production
    // report 2026-12-07). Stop-wake preferences only govern alerts; this is the user's own work.
    wake: true,
    createdAt: Date.now(),
    dedupeKey: 'activity-keepalive'
  } satisfies PetSignal)
}

function syncKeepAlive(): void {
  if (runningChats.size > 0) {
    if (!keepAliveTimer) {
      sendKeepAlive()
      keepAliveTimer = setInterval(sendKeepAlive, 5_000)
    }
    return
  }
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer)
    keepAliveTimer = null
  }
}

function activityTarget(item: ActivityItem): PetOpenTarget | undefined {
  if (item.target?.kind === 'topic') {
    const topicId = Number(item.target.id)
    return Number.isFinite(topicId) ? { kind: 'harness-topic', topicId } : undefined
  }
  return undefined
}

function handleActivitySnapshot(snapshot: ActivitySnapshot): void {
  const present = new Set<string>()
  for (const item of snapshot.items) {
    if (item.kind !== 'chat') continue
    present.add(item.id)
    const prior = seenActivities.get(item.id)
    const target = activityTarget(item)

    if (item.state === 'failed') {
      runningChats.delete(item.id)
      if (prior?.failed) continue
      seenActivities.set(item.id, { startedAt: item.startedAt, failed: true })
      const copy = mainMessages().pet.interaction
      deliver({
        id: nextSignalId(),
        source: 'assistant',
        kind: 'activity-failed',
        priority: 'high',
        expression: 'dizzy',
        action: 'shake',
        createdAt: Date.now(),
        ...(target ? { target } : {}),
        ...(priorityWakeAllowed() ? { wake: true } : {}),
        dedupeKey: `assistant-failed:${item.id}:${item.startedAt}`,
        cooldownMs: 30_000,
        bubble: makeBubble(
          copy.failedTitle,
          copy.failedBody,
          target,
          preferences().bubbleDurationMs
        )
      })
      continue
    }

    if (prior?.startedAt === item.startedAt) continue
    seenActivities.set(item.id, { startedAt: item.startedAt, failed: false })
    runningChats.add(item.id)
    deliver({
      id: nextSignalId(),
      source: 'assistant',
      kind: 'activity-working',
      priority: 'ambient',
      expression: 'curious',
      createdAt: Date.now(),
      ...(target ? { target } : {}),
      dedupeKey: `assistant-working:${item.id}:${item.startedAt}`,
      cooldownMs: 60_000
    })
  }

  for (const id of [...seenActivities.keys()]) {
    if (!present.has(id)) {
      seenActivities.delete(id)
      runningChats.delete(id)
    }
  }
  syncKeepAlive()
}

function priorityWakeAllowed(): boolean {
  return preferences().wakeOnAlert
}

/* ---------------- System adapters ---------------- */

function handlePowerResume(): void {
  deliver({
    id: nextSignalId(),
    source: 'system',
    kind: 'power-resume',
    priority: 'ambient',
    expression: 'surprised',
    action: 'jump',
    createdAt: Date.now(),
    dedupeKey: 'system:power-resume',
    cooldownMs: 10_000,
    wake: true
  })
}

function handlePowerSuspend(): void {
  deliver({
    id: nextSignalId(),
    source: 'system',
    kind: 'power-suspend',
    priority: 'ambient',
    expression: 'sleepy',
    createdAt: Date.now(),
    dedupeKey: 'system:power-suspend',
    cooldownMs: 10_000
  })
}

/* ---------------- Intent execution ---------------- */

function focusMainWindow(): void {
  const win = getMainWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
}

function executeIntent(intent: PetIntent): void {
  if (intent.type === 'open') {
    hidePetBubble()
    clearActiveBubble()
    focusMainWindow()
    if (intent.target.kind === 'harness-topic' || intent.target.kind === 'plugin-route') {
      activateNotificationTarget(intent.target)
      return
    }
    const win = getMainWindow()
    if (win) safeSend(win.webContents, PET_IPC.openTarget, intent.target)
    return
  }
  if (intent.type === 'dismiss' || intent.type === 'ack' || intent.type === 'snooze') {
    hidePetBubble()
    clearActiveBubble()
  }
}

function isTrustedPetSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const pet = getPetWindow()
  return Boolean(
    (pet && event.sender === pet.webContents) || isPetBubbleSender(event)
  )
}

/* ---------------- Lifecycle ---------------- */

/** Register subscriptions and IPC once; called after `initPet()` and before the main window. */
export function initPetInteractionHub(): void {
  if (initialized) return
  initialized = true

  activity.subscribe(handleActivitySnapshot)
  handleActivitySnapshot(activity.getSnapshot())

  notificationCenter.onRequest((event) => {
    try {
      deliver(notificationSignal(event))
    } catch (err) {
      console.warn('[PetInteractions] Notification mapping failed:', err)
    }
  })

  onAppEvent(APP_EVENT_POWER_RESUME, handlePowerResume)
  onAppEvent(APP_EVENT_POWER_SUSPEND, handlePowerSuspend)

  ipcMain.on(PET_IPC.state, (event, state: unknown) => {
    if (!isTrustedPetSender(event)) return
    const sleeping =
      state && typeof state === 'object' ? (state as { sleeping?: unknown }).sleeping : undefined
    if (typeof sleeping === 'boolean') petSleeping = sleeping
  })

  ipcMain.on(PET_IPC.intent, (event, raw: unknown) => {
    if (!isTrustedPetSender(event)) return
    const intent = sanitizePetIntent(raw)
    if (!intent) {
      console.warn('[PetInteractions] Rejected invalid pet intent')
      return
    }
    try {
      executeIntent(intent)
    } catch (err) {
      console.warn('[PetInteractions] Intent execution failed:', err)
    }
  })
}

/** Hide any bubble when the pet window is hidden. Called from the pet module. */
export function hidePetInteractionBubble(): void {
  hidePetBubble()
  clearActiveBubble()
}

/** Diagnostics used by runtime verification / tests. */
export function getPetInteractionDebugState(): {
  sleeping: boolean
  activeBubblePriority?: PetSignalPriority
} {
  return {
    sleeping: petSleeping,
    ...(activeBubblePriority ? { activeBubblePriority } : {})
  }
}

/**
 * Runtime-test hook, only present when the app is launched with `RYTENBENCH_PET_TEST=1`.
 * It lets Electron acceptance tests inject host events without a real AI turn or OS notification.
 */
if (process.env['RYTENBENCH_PET_TEST'] === '1') {
  ;(
    globalThis as unknown as {
      __petTest?: {
        signal: (patch: Partial<PetSignal>) => void
        notification: (request: NotificationRequestEvent['request']) => boolean
        setSleeping: (sleeping: boolean) => void
        resetPolicy: () => void
        activityBegin: (
          id: string,
          topicId?: number
        ) => { done: () => void; fail: () => void }
        state: () => { sleeping: boolean; activeBubblePriority?: PetSignalPriority }
      }
    }
  ).__petTest = {
    signal: (patch) => {
      deliver({
        id: nextSignalId(),
        source: 'assistant',
        kind: 'test',
        priority: 'normal',
        createdAt: Date.now(),
        dedupeKey: `test:${Date.now()}:${Math.random()}`,
        ...patch
      })
    },
    notification: (request) => notificationCenter.notify(request),
    setSleeping: (sleeping) => {
      petSleeping = sleeping
    },
    resetPolicy: () => {
      policy.reset()
    },
    activityBegin: (id, topicId) => {
      const handle = activity.begin({
        id,
        kind: 'chat',
        titleKey: 'shell.activity.chat.title',
        ...(topicId != null ? { target: { kind: 'topic' as const, id: String(topicId) } } : {})
      })
      return { done: () => handle.done(), fail: () => handle.fail() }
    },
    state: getPetInteractionDebugState
  }
}
