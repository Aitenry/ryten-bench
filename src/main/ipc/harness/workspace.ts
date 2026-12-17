import { join, resolve, isAbsolute, sep } from 'path'
import { BrowserWindow, dialog, shell, type OpenDialogOptions } from 'electron'
import type { IpcHandlerMap } from '../register'
import * as fs from 'fs'
import logger from 'electron-log'
import { mainMessages } from '../../i18n'
import { settingsStore } from '../../context'
import { isDatabaseReady } from '../../database/instance'
import { activeWorkspace, syncWorkspaceWatcher } from '../../workspace'
import { isReallyInsideRoot } from '../../workspace/selected-roots'
import { getMainWindow } from '../../windows/window-manager'
import { pickUiWindow } from '../../windows/ui-window'
import { openFileWithTarget, listFileOpenTargets } from '../../services/harness/file-open'
import {
  MAX_WORKSPACE_IMAGE_BYTES,
  resolveWorkspaceImagePath,
  workspaceImageDataUrl
} from '../../services/harness/workspace-image'
import {
  applyReviewChange,
  keepFileChanges,
  listFileChangeHistory,
  listWorkspacePendingChanges,
  obsoleteFileHistoryUnderPath,
  readFileChangeContent,
  rebaseFileHistoryPaths,
  revertFileChange
} from '../../workspace/file-history'
import { markPathWritten } from '../../workspace/file-history'
import {
  createWorkspaceEntry,
  deleteWorkspaceEntry,
  renameWorkspaceEntry
} from '../../workspace/entry-ops'
import type {
  WorkspaceEntryKind,
  WorkspaceEntryOpResult
} from '../../../shared/harness/workspace-entry'
import type {
  ApplyReviewInput,
  ApplyReviewResult,
  ChangeContentResult,
  FileChangesResult,
  KeepChangesResult,
  PendingChangesResult,
  RevertChangeOptions,
  RevertChangeResult
} from '../../workspace/file-change-core'

/**
 * Validate that a renderer-supplied path is inside the AI workspace directory (prevents
 * arbitrary path reads/writes). The renderer process risks being injected or navigated to a
 * remote page (preload exposes the full API), so file IPC entry points must guard their own
 * boundary: non-absolute paths and out-of-bounds paths are rejected.
 * Returns the normalized absolute path.
 */
function configuredWorkspaceRoot(): string {
  const m = mainMessages().error
  const harnessSettings = settingsStore.get('harness') as { workspacePath?: string } | undefined
  const root = harnessSettings?.workspacePath
  if (!root) {
    throw new Error(m.workspaceDirNotConfigured)
  }
  return resolve(root)
}

function assertInsideWorkspace(inputPath: string): string {
  const m = mainMessages().error
  if (typeof inputPath !== 'string' || !isAbsolute(inputPath)) {
    throw new Error(m.invalidPathAbsolute)
  }
  const normalizedRoot = configuredWorkspaceRoot()
  const target = resolve(inputPath)
  if (target !== normalizedRoot && !target.startsWith(normalizedRoot + sep)) {
    throw new Error(m.pathOutsideWorkspace)
  }
  // Symlink escape (security audit S06): string prefix comparison can't stop "a link inside the
  // workspace pointing outside the root". When the target doesn't exist (new file), compare
  // against the realpath of the nearest existing ancestor.
  if (!isReallyInsideRoot(target, normalizedRoot)) {
    throw new Error(m.pathOutsideWorkspace)
  }
  return target
}

/** Run one explorer entry operation, mapping boundary rejections to the shared typed result. */
async function runEntryOperation(
  inputPath: string,
  run: (safePath: string, workspaceRoot: string) => Promise<WorkspaceEntryOpResult>,
  label: string
): Promise<WorkspaceEntryOpResult> {
  let safePath: string
  let workspaceRoot: string
  try {
    workspaceRoot = configuredWorkspaceRoot()
    safePath = assertInsideWorkspace(inputPath)
  } catch (error) {
    return {
      ok: false,
      code: 'outside-workspace',
      message: error instanceof Error ? error.message : String(error)
    }
  }
  try {
    return await run(safePath, workspaceRoot)
  } catch (error) {
    logger.error(`Error in workspace-${label}-entry:`, error)
    return {
      ok: false,
      code: 'failed',
      message: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * File index caps for the composer's `@` reference picker (see `workspace-list-files`).
 * Build output / dependency trees are skipped by name; the entry and depth caps keep a huge
 * workspace from turning the first `@` into a stall.
 */
const MENTION_MAX_ENTRIES = 5000
const MENTION_MAX_DEPTH = 8
const MENTION_IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  '.turbo',
  '.parcel-cache',
  'target',
  'vendor',
  'venv',
  '__pycache__'
])

/**
 * Workspace file browsing + file change review IPC (file operations in the AI workspace
 * directory, the 4th domain of the harness plugin).
 *
 * Channel names are always `harness:<original flat name>` (the 9 flat channels of the former
 * `src/main/ipc/workspace.ts` were renamed one by one). Ownership rationale: these workspace
 * file channels are used only by the harness renderer components (change review and file
 * browser of WorkspacePanel / FileExplorer / FileDiffView, called through the plugin's own
 * `renderer/api.ts` `harnessApi.workspace.*`), and they are AI change-review capability; so
 * they move out of the core group, and disabling the "AI assistant" removes these channels too.
 */
export function workspaceIpcHandlers(): IpcHandlerMap {
  const handlers: IpcHandlerMap = {}
  /** Channel receiver: the plugin's namespace prefix appears only here */
  const handle = (channel: string, handler: (...args: never[]) => unknown): void => {
    handlers[`harness:${channel}`] = handler
  }

  handle('workspace-list-dir', async (dirPath: string) => {
    try {
      const safePath = assertInsideWorkspace(dirPath)
      const dirents = await fs.promises.readdir(safePath, { withFileTypes: true })
      const projected = dirents.map((d) => ({
        name: d.name,
        isDirectory: d.isDirectory(),
        path: join(safePath, d.name)
      }))
      return projected
        .filter((d) => !d.name.startsWith('.') || d.name === '.gitignore')
        .sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
          return a.name.localeCompare(b.name)
        })
    } catch (error) {
      logger.error('Error in workspace-list-dir:', error)
      throw error
    }
  })

  handle('workspace-read-file', async (filePath: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      return await fs.promises.readFile(safePath, 'utf-8')
    } catch (error) {
      logger.error('Error in workspace-read-file:', error)
      throw error
    }
  })

  /**
   * Read an image referenced by a Markdown reply inside the active workspace.
   *
   * The chat renderer cannot load `file://` paths (production runs from `file://` too, but a
   * root-relative `/shot.png` then means the **drive** root) and the CSP only allows `data:`
   * images. This channel bridges the gap: resolve the path against the workspace, prove it stays
   * inside it, verify the bytes are a raster image, and return a data URL.
   *
   * Returns `null` for "not an image / outside the workspace / too large" instead of throwing:
   * a broken image in a reply is content, not an app failure, and the renderer shows its own
   * placeholder for it.
   */
  handle('workspace-read-image', async (inputPath: string) => {
    try {
      const harnessSettings = settingsStore.get('harness') as { workspacePath?: string } | undefined
      const root = harnessSettings?.workspacePath ?? ''
      const candidate = resolveWorkspaceImagePath(inputPath, root)
      if (!candidate) return null
      const safePath = assertInsideWorkspace(candidate)
      const stat = await fs.promises.stat(safePath)
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_WORKSPACE_IMAGE_BYTES) return null
      const bytes = await fs.promises.readFile(safePath)
      const image = workspaceImageDataUrl(bytes)
      if (!image) return null
      return {
        path: safePath,
        dataUrl: image.dataUrl,
        mimeType: image.mimeType,
        bytes: image.bytes
      }
    } catch (error) {
      // Expected for a missing/outside/oversized path; debug keeps logs usable on every screenshot.
      logger.debug('workspace-read-image skipped:', error)
      return null
    }
  })

  /**
   * Open a workspace file with the OS instead of the in-app editor.
   *
   * Used for what a code editor cannot show — images, video, audio, binary documents — so the
   * user's default program opens them (user 2026-12-01: those files used to appear as mojibake in
   * the editor). `code: 'no-association'` means the extension has no default app; the renderer
   * turns that into the "choose an app" dialog.
   *
   * The result is returned instead of thrown: "no association" is a normal outcome, not an IPC
   * failure.
   */
  handle('workspace-open-external', async (filePath: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      const result = await openFileWithTarget(safePath, 'default')
      if (result.ok) {
        logger.info(`[Workspace] Opened with the system app: ${safePath}`)
      } else if (result.code === 'no-association') {
        logger.info(`[Workspace] No default app for: ${safePath}`)
      } else {
        logger.warn(`[Workspace] Failed to open "${safePath}" with the system app:`, result.error)
      }
      return result
    } catch (error) {
      logger.error('Error in workspace-open-external:', error)
      return { ok: false, error: (error as Error).message }
    }
  })

  /**
   * Candidate apps for the "choose an app" dialog: the system default plus every app registered
   * for the extension (Windows registry scan, icons included).
   */
  handle('workspace-file-open-targets', async (filePath: string) => {
    try {
      return await listFileOpenTargets(assertInsideWorkspace(filePath))
    } catch (error) {
      logger.error('Error in workspace-file-open-targets:', error)
      return []
    }
  })

  /** Open a workspace file with a target picked in the chooser (`default` or `app:<exe>`) */
  handle('workspace-file-open-with', async (filePath: string, targetId: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      const result = await openFileWithTarget(safePath, String(targetId))
      if (!result.ok) {
        logger.warn(`[Workspace] Failed to open "${safePath}" with "${targetId}":`, result.error)
      }
      return result
    } catch (error) {
      logger.error('Error in workspace-file-open-with:', error)
      return { ok: false, error: (error as Error).message }
    }
  })

  /**
   * Pick an executable for "browse other apps…" in the chooser.
   *
   * The native file dialog is the only way to reach an app that is not registered for this
   * extension at all; the picked path is launched through the same `app:<exe>` target as the
   * registry entries.
   */
  handle('workspace-choose-open-app', async () => {
    const messages = mainMessages().dialog
    const options: OpenDialogOptions = {
      title: messages.chooseOpenApp,
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: messages.filterPrograms, extensions: ['exe', 'com', 'bat', 'cmd'] }]
          : undefined
    }
    // Parent the dialog to the app window so it does not open behind the main window.
    // Use the main window (see windows/ui-window.ts): "focused or first" can resolve to the
    // desktop-pet window, which is created after the main window and can take focus.
    const win = pickUiWindow(getMainWindow(), BrowserWindow.getAllWindows())
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  /**
   * Flat, bounded index of the workspace files for the composer's `@` reference picker.
   *
   * Why main-side instead of N × `workspace-list-dir` calls from the renderer: one round-trip
   * walks the tree (directory listings are synchronous-ish filesystem work, but the renderer would
   * need hundreds of IPC calls for a real repository, each with its own boundary check). The index
   * is cached by the renderer per workspace path and revalidated whenever the picker opens or the
   * workspace filesystem changes.
   *
   * Reasons for the caps: a mention picker only needs to reach source files, so build output and
   * dependency trees are skipped, hidden directories are ignored, and the walk stops at
   * `MENTION_MAX_ENTRIES` / `MENTION_MAX_DEPTH` instead of freezing the window on a huge monorepo.
   */
  handle('workspace-list-files', async () => {
    const harnessSettings = settingsStore.get('harness') as { workspacePath?: string } | undefined
    const root = harnessSettings?.workspacePath
    if (!root) return { root: '', entries: [] }
    const normalizedRoot = resolve(root)
    const entries: {
      name: string
      path: string
      relPath: string
      isDirectory: boolean
    }[] = []
    let remaining = MENTION_MAX_ENTRIES

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (remaining <= 0 || depth > MENTION_MAX_DEPTH) return
      let dirents: fs.Dirent[]
      try {
        dirents = await fs.promises.readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const dirent of dirents) {
        if (remaining <= 0) return
        const name = dirent.name
        const isDirectory = dirent.isDirectory()
        // Hidden directories (.git, .next, caches) never hold hand-written source worth the walk
        if (isDirectory && name.startsWith('.')) continue
        if (isDirectory && MENTION_IGNORED_DIRS.has(name)) continue
        const fullPath = join(dir, name)
        entries.push({
          name,
          path: fullPath,
          relPath: fullPath
            .slice(normalizedRoot.length + 1)
            .split(sep)
            .join('/'),
          isDirectory
        })
        remaining -= 1
        if (isDirectory) await walk(fullPath, depth + 1)
      }
    }

    try {
      await walk(normalizedRoot, 0)
      return { root: normalizedRoot, entries }
    } catch (error) {
      logger.error('Error in workspace-list-files:', error)
      return { root: normalizedRoot, entries }
    }
  })

  /**
   * User saves a file in the workspace (editor Ctrl+S).
   *
   * The user's own saves don't create pending-review changes (pending review only targets model
   * changes); but if this save is the result of a "diff review", it goes through
   * workspace-apply-review.
   */
  handle('workspace-save-file', async (filePath: string, content: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      await fs.promises.writeFile(safePath, content, 'utf-8')
      // Self-write marker: the file watcher must not treat it as an "external change"
      markPathWritten(safePath)
      return true
    } catch (error) {
      logger.error('Error in workspace-save-file:', error)
      throw error
    }
  })

  handle(
    'workspace-create-entry',
    async (
      parentPath: string,
      name: string,
      kind: WorkspaceEntryKind
    ): Promise<WorkspaceEntryOpResult> => {
      const result = await runEntryOperation(
        parentPath,
        (safeParent, workspaceRoot) =>
          createWorkspaceEntry({ workspaceRoot, parentPath: safeParent, name, kind }),
        'create'
      )
      if (result.ok) {
        markPathWritten(result.path)
        logger.info(
          `[Workspace] Created ${result.isDirectory ? 'directory' : 'file'} in the explorer: ${result.path}`
        )
      }
      return result
    }
  )

  handle(
    'workspace-rename-entry',
    async (targetPath: string, newName: string): Promise<WorkspaceEntryOpResult> => {
      const result = await runEntryOperation(
        targetPath,
        (safeTarget, workspaceRoot) =>
          renameWorkspaceEntry({ workspaceRoot, targetPath: safeTarget, newName }),
        'rename'
      )
      if (result.ok) {
        if (result.oldPath) markPathWritten(result.oldPath)
        markPathWritten(result.path)
        logger.info(`[Workspace] Renamed in the explorer: ${result.oldPath} -> ${result.path}`)
        if (result.oldPath && result.oldPath !== result.path) {
          try {
            await rebaseFileHistoryPaths(
              configuredWorkspaceRoot(),
              result.oldPath,
              result.path,
              result.isDirectory
            )
          } catch (error) {
            logger.warn('[Workspace] Failed to rebase file history after rename:', error)
          }
        }
      }
      return result
    }
  )

  handle('workspace-delete-entry', async (targetPath: string): Promise<WorkspaceEntryOpResult> => {
    const result = await runEntryOperation(
      targetPath,
      (safeTarget, workspaceRoot) =>
        deleteWorkspaceEntry({ workspaceRoot, targetPath: safeTarget }),
      'delete'
    )
    if (result.ok) {
      markPathWritten(result.path)
      logger.info(
        `[Workspace] Deleted ${result.isDirectory ? 'directory' : 'file'} from the explorer: ${result.path}`
      )
      const active = activeWorkspace()
      if (active) {
        try {
          await obsoleteFileHistoryUnderPath(active.id, result.path, result.isDirectory)
        } catch (error) {
          logger.warn('[Workspace] Failed to clear file history after delete:', error)
        }
      }
    }
    return result
  })

  /** Reveal a workspace file/folder in the OS file manager (selects the entry when supported) */
  handle('workspace-reveal-entry', async (targetPath: string): Promise<WorkspaceEntryOpResult> => {
    return await runEntryOperation(
      targetPath,
      async (safePath) => {
        let stat: fs.Stats
        try {
          stat = await fs.promises.lstat(safePath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { ok: false, code: 'not-found' }
          }
          return {
            ok: false,
            code: 'failed',
            message: error instanceof Error ? error.message : String(error)
          }
        }
        shell.showItemInFolder(safePath)
        return { ok: true, path: safePath, isDirectory: stat.isDirectory() }
      },
      'reveal'
    )
  })

  // --- File change history (traceable / revertible) ---
  //
  // One typed result per channel: a failure must be distinguishable from "nothing pending"
  // (the old handlers returned []/null on errors, which silently cleared every badge), and the
  // renderer gets structured review results (file-changed / no-snapshot) instead of a generic
  // "failed" toast.

  /** All pending-review changes in the current workspace (scoped to the visible session root) */
  handle('workspace-changes-pending', async (): Promise<PendingChangesResult> => {
    try {
      syncWorkspaceWatcher()
      const active = activeWorkspace()
      if (!active) return { ok: true, changes: [] }
      // All chat sessions share the same chat workspace root, so the active workspace path scopes
      // the pending changes to exactly what the explorer currently shows.
      const changes = await listWorkspacePendingChanges(active.id, active.path)
      return { ok: true, changes }
    } catch (error) {
      // While the profile is sealed by the lock screen (the database is deliberately closed) or the
      // database is still starting there is simply nothing to show. Report an empty list instead of
      // a failure and skip the error log: the renderer polls this channel and used to fill the log
      // with "Database has not been initialized yet" while locked.
      if (!isDatabaseReady()) {
        logger.debug(
          'workspace-changes-pending: the local profile is unavailable (locked/starting)'
        )
        return { ok: true, changes: [] }
      }
      logger.error('Error in workspace-changes-pending:', error)
      return { ok: false, message: (error as Error).message }
    }
  })

  /** Change history of a single file (reverse chronological, newest first) */
  handle('workspace-changes-file', async (filePath: string): Promise<FileChangesResult> => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      return { ok: true, changes: await listFileChangeHistory(safePath) }
    } catch (error) {
      logger.error('Error in workspace-changes-file:', error)
      return { ok: false, message: (error as Error).message }
    }
  })

  /** Before/after content of one change (data source for the diff view) */
  handle('workspace-change-content', async (id: number): Promise<ChangeContentResult> => {
    try {
      return await readFileChangeContent(id)
    } catch (error) {
      logger.error('Error in workspace-change-content:', error)
      return { available: false, reason: 'error' }
    }
  })

  /** Review: keep (clears the pending-review marker, disk content untouched) */
  handle('workspace-change-keep', async (ids: number[]): Promise<KeepChangesResult> => {
    try {
      const count = await keepFileChanges(Array.isArray(ids) ? ids : [])
      return { ok: true, count }
    } catch (error) {
      logger.error('Error in workspace-change-keep:', error)
      return { ok: false, message: (error as Error).message }
    }
  })

  /**
   * Review: revert to before one change (writes the pre-change snapshot back to disk).
   * Without `force`, a conflict with later edits is reported as `file-changed` so the user can
   * decide instead of silently losing content.
   */
  handle(
    'workspace-change-revert',
    async (id: number, options?: RevertChangeOptions): Promise<RevertChangeResult> => {
      try {
        return await revertFileChange(id, options ?? {})
      } catch (error) {
        logger.error('Error in workspace-change-revert:', error)
        return { ok: false, code: 'write-failed', message: (error as Error).message }
      }
    }
  )

  /**
   * Persist the "diff review result": write the content the user selected back to the file and
   * mark the pending changes the diff view actually displayed as kept.
   */
  handle('workspace-apply-review', async (input: ApplyReviewInput): Promise<ApplyReviewResult> => {
    try {
      const active = activeWorkspace()
      if (!active) return { ok: false, code: 'invalid-path' }
      if (typeof input?.filePath !== 'string' || typeof input?.content !== 'string') {
        return { ok: false, code: 'invalid-path' }
      }
      const safePath = assertInsideWorkspace(input.filePath)
      return await applyReviewChange(active.id, active.path, {
        filePath: safePath,
        content: input.content,
        changeIds: Array.isArray(input.changeIds) ? input.changeIds : undefined
      })
    } catch (error) {
      logger.error('Error in workspace-apply-review:', error)
      return { ok: false, code: 'write-failed', message: (error as Error).message }
    }
  })
  return handlers
}
