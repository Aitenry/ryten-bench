import { join, resolve, isAbsolute, sep } from 'path'
import { BrowserWindow, dialog, type OpenDialogOptions } from 'electron'
import type { IpcHandlerMap } from '../register'
import * as fs from 'fs'
import logger from 'electron-log'
import { mainMessages } from '../../i18n'
import { settingsStore } from '../../context'
import { activeWorkspace, syncWorkspaceWatcher } from '../../workspace'
import { isReallyInsideRoot, workspacePathKey } from '../../workspace/selected-roots'
import { chatWorkspaceRoot } from '../../services/harness/chat/workspace'
import { visibleChatRootEntries } from '../../services/harness/chat/listing'
import { openFileWithTarget, listFileOpenTargets } from '../../services/harness/file-open'
import { markPathWritten, recordFileChange } from '../../workspace/file-history'
import {
  keepFileChanges,
  listFileChangeHistory,
  listWorkspacePendingChanges,
  readFileChangeContent,
  revertFileChange
} from '../../workspace/file-history'

/**
 * Validate that a renderer-supplied path is inside the AI workspace directory (prevents
 * arbitrary path reads/writes). The renderer process risks being injected or navigated to a
 * remote page (preload exposes the full API), so file IPC entry points must guard their own
 * boundary: non-absolute paths and out-of-bounds paths are rejected.
 * Returns the normalized absolute path.
 */
function assertInsideWorkspace(inputPath: string): string {
  const m = mainMessages().error
  if (typeof inputPath !== 'string' || !isAbsolute(inputPath)) {
    throw new Error(m.invalidPathAbsolute)
  }
  const harnessSettings = settingsStore.get('harness') as { workspacePath?: string } | undefined
  const root = harnessSettings?.workspacePath
  if (!root) {
    throw new Error(m.workspaceDirNotConfigured)
  }
  const normalizedRoot = resolve(root)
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
      /**
       * Chat mode's blank session uses the chat root as its working directory (there is no topic
       * id yet, so there is no `<chat>/<topic id>/`), and the root's children are exactly the
       * other sessions' directories, named by topic id. Listing them shows internal ids in the
       * explorer ("the explorer read the id itself in", user report) and exposes one session's
       * files to another, so they are hidden **only** when the chat root itself is listed.
       * Files in the root and the contents of a session directory stay visible.
       */
      const visible =
        workspacePathKey(safePath) === workspacePathKey(chatWorkspaceRoot())
          ? visibleChatRootEntries(projected)
          : projected
      return visible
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
    // Parent the dialog to the app window so it does not open behind the main window
    const win =
      BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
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
   * is cached by the renderer per workspace path, so this runs at most once per workspace switch.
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
          relPath: fullPath.slice(normalizedRoot.length + 1).split(sep).join('/'),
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

  // --- File change history (traceable / revertible) ---

  /** All pending-review changes in the current workspace (used by explorer badges + tab corner badges) */
  handle('workspace-changes-pending', async () => {
    try {
      syncWorkspaceWatcher()
      const active = activeWorkspace()
      if (!active) return []
      return await listWorkspacePendingChanges(active.id)
    } catch (error) {
      logger.error('Error in workspace-changes-pending:', error)
      return []
    }
  })

  /** Change history of a single file (reverse chronological, newest first) */
  handle('workspace-changes-file', async (filePath: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      return await listFileChangeHistory(safePath)
    } catch (error) {
      logger.error('Error in workspace-changes-file:', error)
      return []
    }
  })

  /** Before/after content of one change (data source for the diff view) */
  handle('workspace-change-content', async (id: number) => {
    try {
      return await readFileChangeContent(id)
    } catch (error) {
      logger.error('Error in workspace-change-content:', error)
      return null
    }
  })

  /** Review: keep (clears the pending-review marker, disk content untouched) */
  handle('workspace-change-keep', async (ids: number[]) => {
    try {
      return await keepFileChanges(Array.isArray(ids) ? ids : [])
    } catch (error) {
      logger.error('Error in workspace-change-keep:', error)
      return 0
    }
  })

  /** Review: revert to before one change (writes the pre-change snapshot back to disk) */
  handle('workspace-change-revert', async (id: number) => {
    try {
      return await revertFileChange(id)
    } catch (error) {
      logger.error('Error in workspace-change-revert:', error)
      return { error: (error as Error).message }
    }
  })

  /**
   * Persist the "diff review result": write the content the user selected in the diff view back
   * to the file, and mark all pending-review changes of that file as kept.
   *
   * If the review result differs from the model's final written content (the user made per-hunk
   * choices), an extra `review` change is recorded so there is a trace of "what was actually
   * left this time".
   */
  handle('workspace-apply-review', async (filePath: string, content: string) => {
    try {
      const safePath = assertInsideWorkspace(filePath)
      const active = activeWorkspace()
      const pending = active ? await listWorkspacePendingChanges(active.id) : []
      const mine = pending.filter((c) => c.path === safePath)

      const current = await fs.promises.readFile(safePath, 'utf-8').catch(() => null)
      await fs.promises.writeFile(safePath, content, 'utf-8')
      markPathWritten(safePath)

      if (active && mine.length > 0) {
        const latest = mine[mine.length - 1]
        if (current !== null && current !== content) {
          await recordFileChange({
            workspaceId: active.id,
            workspaceRoot: active.path,
            realPath: safePath,
            before: current,
            after: content,
            source: 'review',
            status: 'kept',
            topicId: latest.topicId,
            callId: latest.callId,
            note: 'review'
          })
        }
        await keepFileChanges(mine.map((c) => c.id))
      }
      return { ok: true }
    } catch (error) {
      logger.error('Error in workspace-apply-review:', error)
      return { error: (error as Error).message }
    }
  })

  return handlers
}
