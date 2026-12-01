/**
 * Plugin host root key constants.
 *
 * Root keys: capabilities the host skeleton always provides; plugins can only inject them, never
 * provide them — this guarantees a view can never override the host (consumers may only declare
 * dependencies against the shared context).
 *
 * Plugins have **no sidebar slot**: the former `menu` / `globalComponent` / `bottomBar` /
 * `navEntry` registries are gone. Plugin pages are opened from the plugin repository or from the
 * plugin quick switcher (Ctrl/Cmd+K), so the shell navigation stays a fixed list owned by core.
 */
export const HOST_KEYS = [
  'route',
  'settingsSection',
  'appProvider',
  'api',
  'i18n',
  'events',
  'storage',
  'badge'
] as const
