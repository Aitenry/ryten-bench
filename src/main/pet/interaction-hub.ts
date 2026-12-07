/**
 * Desktop pet interaction hub.
 *
 * Single main-process consumer of host events (activity feed, OS-notification requests, power
 * events). It normalises them into `PetSignal`s, applies the pure delivery policy and forwards the
 * reaction to the pet renderer. The pet only animates: notification text stays in the OS
 * notification, so the pet never shows a duplicate card on screen.
 */
import { ipcMain, type IpcMainEvent } from 'electron'
import { activity } from '../activity'
import type { ActivitySnapshot } from '../../shared/activity'
import { notificationCenter } from '../notifications'
import type { NotificationRequestEvent } from '../notifications/center'
import { onAppEvent } from '../plugins/app-events'
import {
  APP_EVENT_POWER_RESUME,
  APP_EVENT_POWER_SUSPEND
} from '../plugins/app-hooks'
import { safeSend } from '../safe-send'
import { PET_IPC } from '../../shared/pet'
import {
  resolvePetInteractionPreferences,
  type PetSignal,
  type PetSignalPriority,
  type PetSignalSource
} from '../../shared/pet-interactions'
import { getPetWindow, isPetVisible, readPetSettings } from './index'
import { PetInteractionPolicy } from './policy'

let initialized = false
let signalSequence = 0
let petSleeping = false
const policy = new PetInteractionPolicy()

function nextSignalId(): string {
  signalSequence += 1
  return `pet-signal-${Date.now()}-${signalSequence}`
}

function preferences(): ReturnType<typeof resolvePetInteractionPreferences> {
  return resolvePetInteractionPreferences(readPetSettings().interactions)
}

function deliver(signal: PetSignal): void {
  const pet = getPetWindow()
  if (!pet || !isPetVisible()) return

  const now = Date.now()
  const decision = policy.decide(signal, {
    now,
    petVisible: true,
    petSleeping,
    preferences: preferences()
  })
  if (!decision.animate && !decision.wake) return

  const rendererSignal: PetSignal = {
    ...signal,
    animate: decision.animate,
    wake: decision.wake
  }
  safeSend(pet.webContents, PET_IPC.signal, rendererSignal)

  policy.markDelivered(signal, now)
}

/* ---------------- Notification adapter ---------------- */

function notificationSignal(event: NotificationRequestEvent): PetSignal {
  const { request, dedupeKey } = event
  const kind = request.kind
  let source: PetSignalSource = 'notification'
  let priority: PetSignalPriority = 'normal'
  let expression: PetSignal['expression'] = 'curious'
  let action: PetSignal['action'] = 'bounce'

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
      break
    case 'plugin':
      source = 'plugin'
      priority = 'normal'
      expression = 'curious'
      action = 'bounce'
      break
    default:
      break
  }

  return {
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
    ...(priority === 'critical' ? { wake: true } : {})
  }
}

/* ---------------- Activity adapter ---------------- */

interface SeenActivity {
  startedAt: number
  failed: boolean
}

const seenActivities = new Map<string, SeenActivity>()
const runningChats = new Set<string>()
let keepAliveTimer: NodeJS.Timeout | null = null

/**
 * Keep the running chat activity items fresh.
 *
 * `ActivityCenter` drops a running item that has not been updated for 30 minutes, and a chat item
 * receives no updates between `begin` and `done`. A turn can run longer than that (long tool loops
 * included); without this refresh its item is swept, the hub loses the only evidence that the model
 * is still writing, the keep-alives stop and the pet may fall asleep mid-output.
 */
function refreshRunningChats(): void {
  for (const id of runningChats) activity.update(id, {})
}

function sendKeepAlive(): void {
  refreshRunningChats()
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

function handleActivitySnapshot(snapshot: ActivitySnapshot): void {
  const present = new Set<string>()
  for (const item of snapshot.items) {
    if (item.kind !== 'chat') continue
    present.add(item.id)
    const prior = seenActivities.get(item.id)

    if (item.state === 'failed') {
      runningChats.delete(item.id)
      if (prior?.failed) continue
      seenActivities.set(item.id, { startedAt: item.startedAt, failed: true })
      deliver({
        id: nextSignalId(),
        source: 'assistant',
        kind: 'activity-failed',
        priority: 'high',
        expression: 'dizzy',
        action: 'shake',
        createdAt: Date.now(),
        ...(priorityWakeAllowed() ? { wake: true } : {}),
        dedupeKey: `assistant-failed:${item.id}:${item.startedAt}`,
        cooldownMs: 30_000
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

/* ---------------- Lifecycle ---------------- */

/** Reports the pet renderer's sleep state; only the pet window may send it. */
function isTrustedPetSender(event: IpcMainEvent): boolean {
  const pet = getPetWindow()
  return Boolean(pet && event.sender === pet.webContents)
}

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
}

/** Diagnostics used by runtime verification / tests. */
export function getPetInteractionDebugState(): { sleeping: boolean } {
  return { sleeping: petSleeping }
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
        state: () => { sleeping: boolean }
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
