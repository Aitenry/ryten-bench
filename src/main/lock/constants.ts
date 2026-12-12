/**
 * Lock-screen constants (main-process import path).
 *
 * The values live in `src/shared/lock.ts` because the settings UI consumes the same enum; this
 * module keeps the historical `main/lock/constants` import path and re-exports them unchanged.
 */
export {
  AUTO_LOCK_MINUTES_OPTIONS,
  DEFAULT_AUTO_LOCK_MINUTES,
  isAutoLockMinutes,
  type AutoLockMinutes
} from '../../shared/lock'
