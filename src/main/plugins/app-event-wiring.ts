import { app, powerMonitor } from 'electron'
import logger from 'electron-log'
import { emitAppEvent } from './app-events'
import {
  APP_EVENT_POWER_RESUME,
  APP_EVENT_POWER_SUSPEND,
  APP_EVENT_WINDOW_BLUR,
  APP_EVENT_WINDOW_FOCUS
} from './app-hooks'

/**
 * Wire **host lifecycle moments** that plugins can observe through `ctx.onAppEvent(...)`.
 *
 * Why here instead of each consumer subscribing to Electron directly: a plugin that holds its own
 * socket needs "focus / blur / resume / suspend" to reconnect or back off, but third-party code
 * must not subscribe to app-level Electron emitters (those are never unbound and would keep a
 * disabled plugin alive). Emitting through the plugin app-event bus keeps the same reversibility as
 * every other plugin hook.
 *
 * Idempotent: repeated calls are a no-op (the host is initialized once, but tests call it too).
 */
let wired = false

export function wirePluginAppEvents(): void {
  if (wired) return
  wired = true

  app.on('browser-window-focus', () => emitAppEvent(APP_EVENT_WINDOW_FOCUS))
  app.on('browser-window-blur', () => emitAppEvent(APP_EVENT_WINDOW_BLUR))

  try {
    powerMonitor.on('resume', () => emitAppEvent(APP_EVENT_POWER_RESUME))
    powerMonitor.on('suspend', () => emitAppEvent(APP_EVENT_POWER_SUSPEND))
  } catch (err) {
    // Some Linux/CI environments have no power monitor: plugins simply never see these events
    logger.debug('[Plugins] powerMonitor lifecycle events unavailable:', err)
  }
}
