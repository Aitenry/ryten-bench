/**
 * Composition root for the data platform in the main process.
 *
 * One HLC clock and one transactional-outbox recorder are shared for the whole process: every local
 * mapper write stamps through the same clock, and the sync engine can later observe remote
 * timestamps into that same clock (so a local edit always sorts after the remote change it has
 * already applied).
 *
 * ## Device id
 *
 * The HLC device id must be stable for the lifetime of the installation: it is the final
 * tie-breaker of the total order, so changing it could reorder previously written changes. It also
 * must not live in the account data space, because switching accounts swaps the userData-level
 * account container (see `profiles/manager.ts`: `PROFILE_ITEMS` are renamed between accounts). The
 * id is therefore persisted in a small **machine-level** file at the userData root, which a profile
 * switch never moves. The value is a random id rather than a hash of machine attributes: machine
 * attributes change with the hostname/user, while a random value only needs to survive restarts.
 *
 * Why not reuse the Lattice device fingerprint: it lives under `src/main/lattice/**`, and only the
 * connected cloud seam may import Lattice code (`src/main/cloud/connected.ts`); a pristine build
 * bundles none of it. The data platform is edition-independent, so it owns this tiny edition-neutral
 * identity file instead.
 *
 * The module is imported by the notes mappers, which only load in the main process after
 * `./environment` has pinned the userData directory (the first import in `src/main/index.ts`), so
 * resolving the path here is safe.
 */
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import logger from 'electron-log'
import { IS_CONNECTED_BUILD } from '../../shared/edition/runtime.ts'
import { renameSyncWithRetry } from '../shared/rename-with-retry.ts'
import { ChangeRecorder } from './app/change-recorder.ts'
import { createHlcClock, type HlcClock } from './domain/hlc.ts'

/** Machine-level file under the userData root (never moved by an account/profile switch). */
const DEVICE_FILE_NAME = 'data-platform-device.json'
const DEVICE_FILE_VERSION = 1

function deviceFilePath(): string {
  return path.join(app.getPath('userData'), DEVICE_FILE_NAME)
}

/** Returns the persisted id, or `null` when the file is missing/corrupt. */
function readDeviceFile(): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(deviceFilePath(), 'utf-8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Record<string, unknown>
    if (record.version !== DEVICE_FILE_VERSION) return null
    if (typeof record.deviceId !== 'string' || record.deviceId.trim() === '') return null
    return record.deviceId
  } catch (error) {
    // ENOENT on the first run is expected; anything else is worth reporting.
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      logger.warn('[DataPlatform] Failed to read the device id file, generating a new one:', error)
    }
    return null
  }
}

function writeDeviceFile(deviceId: string): void {
  const file = deviceFilePath()
  const tmp = `${file}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      tmp,
      `${JSON.stringify({ version: DEVICE_FILE_VERSION, deviceId }, null, 2)}\n`,
      'utf-8'
    )
    renameSyncWithRetry(tmp, file)
  } catch (error) {
    logger.warn('[DataPlatform] Failed to persist the device id:', error)
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      // Failing to clean up the temp file is not worth reporting
    }
  }
}

/**
 * Stable per-installation id used as the HLC tie-breaker (and later as the sync device id).
 *
 * Falls back to a process-local random id when the file cannot be read or written: losing the
 * tie-breaker across restarts is far better than refusing every local write.
 */
function resolveDeviceId(): string {
  const stored = readDeviceFile()
  if (stored !== null) return stored
  const generated = randomUUID()
  writeDeviceFile(generated)
  return generated
}

const DEVICE_ID = resolveDeviceId()

/** The device id of this installation (shared with the sync engine when it is wired). */
export function getDataPlatformDeviceId(): string {
  return DEVICE_ID
}

/** The single HLC clock of this process (local edits tick it; the sync engine observes into it). */
export const hlcClock: HlcClock = createHlcClock({ deviceId: DEVICE_ID })

/**
 * Whether mapper writes should append an outbox row.
 *
 * Only the connected build has a sync engine that consumes `data_change`; a pristine build would
 * accumulate those rows forever, so recording is disabled there. The mappers still perform their
 * domain writes (the outbox append is an optional extra step inside the same transaction).
 */
export const recordingEnabled: boolean = IS_CONNECTED_BUILD

/** The single change recorder of this process; every mapper write goes through it. */
export const changeRecorder: ChangeRecorder = new ChangeRecorder({ clock: hlcClock })

/**
 * Local-write observer hook: set by the connected sync composition to `scheduler.requestPush()`,
 * cleared when the loop stops, unused in a pristine build.
 *
 * The implementation lives in `./local-change.ts` rather than here because the notes write cores
 * must import it while staying free of Electron (this module reads `app.getPath('userData')` at load
 * time and is therefore unsuitable for the plain Node test runner). The functions are re-exported
 * from the composition root so feature wiring has one obvious import site.
 */
export {
  notifyLocalChange,
  setLocalChangeListener,
  type LocalChangeListener
} from './local-change.ts'
