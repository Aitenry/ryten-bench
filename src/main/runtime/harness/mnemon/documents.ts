import * as fs from 'fs'
import * as path from 'path'
import logger from 'electron-log'
import { mainFormat, mainToolMessages } from '../../../i18n'
import { hashOf } from './runtime-memory'
import {
  DOCUMENTS_ACTIVE_LIMIT_BYTES,
  DOCUMENTS_VERSION,
  DOCUMENT_MAX_BYTES,
  type DocumentMutation,
  type DocumentMutationResult,
  type DocumentRecord,
  type DocumentSearchResult,
  type DocumentSnapshot,
  type DocumentView
} from './types'

/**
 * DocumentController — Project Documents control plane
 *
 * - `index.json` is the metadata source of truth; managed Markdown copies carry generated
 *   frontmatter;
 * - Layers: active (included in default search) / archived (cold layer, not counted toward active
 *   capacity);
 * - Active total 10 MiB / 2 MiB per document; when capacity is insufficient, archived candidates are
 *   chosen by LRU (lastAccessedAt);
 * - Search only covers active (unless includeArchived is set explicitly); a hit updates
 *   lastAccessedAt (LRU ordering).
 */

interface DocumentIndexFile {
  version: number
  documents: DocumentRecord[]
}

interface ArchiveOptions {
  summary: string
  /** Cold references written into the long-term layer when archiving (memoryBodyIds provided by the caller) */
  memoryBodyIds?: string[]
}

export class DocumentController {
  readonly directory: string
  readonly activeDirectory: string
  readonly archivedDirectory: string
  readonly indexPath: string
  readonly limitBytes = DOCUMENTS_ACTIVE_LIMIT_BYTES

  private queue: Promise<unknown> = Promise.resolve()
  private cached: DocumentIndexFile | null = null

  constructor(storageRoot: string) {
    this.directory = path.join(storageRoot, 'documents')
    this.activeDirectory = path.join(this.directory, 'active')
    this.archivedDirectory = path.join(this.directory, 'archived')
    this.indexPath = path.join(this.directory, 'index.json')
    this.initialize()
  }

  private initialize(): void {
    fs.mkdirSync(this.activeDirectory, { recursive: true })
    fs.mkdirSync(this.archivedDirectory, { recursive: true })
    const index = this.readIndex()
    if (!fs.existsSync(this.indexPath)) {
      this.persistIndex(index)
    }
    this.reconcileFiles(index)
  }

  /** Directory snapshot */
  snapshot(): DocumentSnapshot {
    const index = this.readIndex()
    const active = index.documents.filter((d) => d.status === 'active')
    const archived = index.documents.filter((d) => d.status === 'archived')
    return {
      directory: this.directory,
      indexPath: this.indexPath,
      generatedAt: new Date().toISOString(),
      limitBytes: this.limitBytes,
      activeBytes: active.reduce((sum, d) => sum + d.sizeBytes, 0),
      activeCount: active.length,
      archivedCount: archived.length,
      total: index.documents.length,
      documents: index.documents.map((d) => ({
        ...d,
        healthy: fs.existsSync(this.pathFor(d)),
        excerpt: this.excerpt(d.title, d.description)
      }))
    }
  }

  /** Read one document */
  get(id: string): DocumentView | undefined {
    const index = this.readIndex()
    const record = index.documents.find((d) => d.id === id)
    if (!record) return undefined
    return this.view(record)
  }

  /** Search (covers active only; hits update lastAccessedAt for LRU) */
  async search(
    query: string,
    options: { includeArchived?: boolean; limit?: number } = {}
  ): Promise<DocumentSearchResult> {
    const run = async (): Promise<DocumentSearchResult> => {
      const index = this.readIndex()
      const limit = options.limit ?? 10
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length > 0)
      const candidates = index.documents.filter(
        (d) => d.status === 'active' || (options.includeArchived && d.status === 'archived')
      )
      const scored = candidates
        .map((d) => {
          const title = d.title.toLowerCase()
          const description = d.description.toLowerCase()
          let score = 0
          if (terms.length === 0) {
            score = 1
          } else {
            for (const term of terms) {
              if (title.includes(term)) score += 5
              if (description.includes(term)) score += 3
            }
          }
          return { record: d, score }
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)

      // Hits update lastAccessedAt (LRU ordering) and are written back to the index
      let touched = false
      const now = new Date().toISOString()
      for (const hit of scored) {
        if (hit.record.lastAccessedAt !== now) {
          hit.record.lastAccessedAt = now
          touched = true
        }
      }
      if (touched) {
        this.persistIndex(index)
      }

      return {
        query,
        includeArchived: options.includeArchived ?? false,
        total: scored.length,
        generatedAt: now,
        results: scored.map(({ record, score }) => ({
          ...this.view(record),
          score,
          excerpt: this.excerpt(record.title, record.description)
        }))
      }
    }
    return (await this.enqueue(run)) as DocumentSearchResult
  }

  /** Create / update a document */
  async mutate(request: DocumentMutation): Promise<DocumentMutationResult> {
    const run = async (): Promise<DocumentMutationResult> => {
      const tm = mainToolMessages().mnemon
      const index = this.readIndex()
      const now = new Date().toISOString()

      if (request.action === 'create') {
        const content = request.content
        const sizeBytes = Buffer.byteLength(content, 'utf-8')
        if (sizeBytes > DOCUMENT_MAX_BYTES) {
          throw new Error(mainFormat(tm.errors.documentTooLarge, { limit: DOCUMENT_MAX_BYTES }))
        }
        // Capacity planning: 10 MiB total active
        const activeBytes = index.documents
          .filter((d) => d.status === 'active')
          .reduce((sum, d) => sum + d.sizeBytes, 0)
        if (activeBytes + sizeBytes > this.limitBytes) {
          throw new Error(
            mainFormat(tm.errors.documentCapacityExceeded, {
              limit: this.limitBytes,
              current: activeBytes,
              needed: sizeBytes
            })
          )
        }

        const id = crypto.randomUUID()
        const filename = `${id}.md`
        const record: DocumentRecord = {
          id,
          title: request.title.trim(),
          description: request.description?.trim() ?? '',
          status: 'active',
          filename,
          relativePath: `active/${filename}`,
          sourcePaths: this.normalizeSourcePaths(request.sourcePaths),
          createdAt: now,
          updatedAt: now,
          lastAccessedAt: now,
          revision: 1,
          contentHash: hashOf(content),
          sizeBytes
        }
        index.documents.push(record)
        this.persistDocument(record, content)
        this.persistIndex(index)
        return { success: true, action: 'created', document: this.view(record) }
      }

      // update
      const record = index.documents.find((d) => d.id === request.id)
      if (!record) throw new Error(mainFormat(tm.errors.documentNotFound, { id: request.id }))
      if (record.status !== 'active') {
        throw new Error(mainFormat(tm.errors.documentArchived, { id: request.id }))
      }
      if (request.title !== undefined) record.title = request.title.trim()
      if (request.description !== undefined) record.description = request.description.trim()
      if (request.content !== undefined) {
        const sizeBytes = Buffer.byteLength(request.content, 'utf-8')
        if (sizeBytes > DOCUMENT_MAX_BYTES) {
          throw new Error(mainFormat(tm.errors.documentTooLarge, { limit: DOCUMENT_MAX_BYTES }))
        }
        const activeBytes = index.documents
          .filter((d) => d.status === 'active' && d.id !== record.id)
          .reduce((sum, d) => sum + d.sizeBytes, 0)
        if (activeBytes + sizeBytes > this.limitBytes) {
          throw new Error(tm.errors.documentCapacityExceededOnUpdate)
        }
        record.contentHash = hashOf(request.content)
        record.sizeBytes = sizeBytes
        this.persistDocument(record, request.content)
      }
      record.updatedAt = now
      record.revision += 1
      this.persistIndex(index)
      return { success: true, action: 'updated', document: this.view(record) }
    }
    return (await this.enqueue(run)) as DocumentMutationResult
  }

  /** Permanently delete a document and its managed Markdown copy. */
  async remove(id: string): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      const index = this.readIndex()
      const record = index.documents.find((d) => d.id === id)
      if (!record) {
        throw new Error(mainFormat(mainToolMessages().mnemon.errors.documentNotFound, { id }))
      }
      fs.rmSync(this.pathFor(record), { force: true })
      index.documents = index.documents.filter((candidate) => candidate.id !== id)
      this.persistIndex(index)
      logger.info(`[Mnemon.Documents] Deleted document ${record.title} (${id})`)
      return true
    }
    return (await this.enqueue(run)) as boolean
  }

  /** Archive: move an active document into archived (write the long-term cold reference first, then migrate the text) */
  async archive(id: string, details: ArchiveOptions): Promise<DocumentMutationResult> {
    const run = async (): Promise<DocumentMutationResult> => {
      const tm = mainToolMessages().mnemon
      const index = this.readIndex()
      const record = index.documents.find((d) => d.id === id)
      if (!record) throw new Error(mainFormat(tm.errors.documentNotFound, { id }))
      if (record.status !== 'active') {
        throw new Error(mainFormat(tm.errors.documentNotActive, { id }))
      }

      const now = new Date().toISOString()
      record.status = 'archived'
      record.archivedAt = now
      record.archiveSummary = details.summary
      record.relativePath = `archived/${record.filename}`
      record.revision += 1
      record.updatedAt = now

      // Migrate the source file
      const srcPath = path.join(this.activeDirectory, record.filename)
      const dstPath = path.join(this.archivedDirectory, record.filename)
      if (fs.existsSync(srcPath)) {
        fs.renameSync(srcPath, dstPath)
      }
      this.persistIndex(index)
      logger.info(
        `[Mnemon.Documents] Archived document ${record.title} (${details.summary}, cold references ${details.memoryBodyIds?.join(',') ?? 'none'})`
      )
      return { success: true, action: 'archived', document: this.view(record) }
    }
    return (await this.enqueue(run)) as DocumentMutationResult
  }

  // --------------------------------------------------------------------------
  // Internal implementation
  // --------------------------------------------------------------------------

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Check that files on disk match the index (repair missing managed copies at startup) */
  private reconcileFiles(index: DocumentIndexFile): void {
    for (const record of index.documents) {
      const filePath = this.pathFor(record)
      if (!fs.existsSync(filePath)) {
        logger.warn(`[Mnemon.Documents] Managed copy missing, recreating: ${record.relativePath}`)
        fs.writeFileSync(filePath, this.renderMarkdown(record, ''), 'utf-8')
      }
    }
  }

  private readIndex(): DocumentIndexFile {
    if (this.cached) return this.cached
    try {
      if (fs.existsSync(this.indexPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexPath, 'utf-8')) as DocumentIndexFile
        if (parsed.version === DOCUMENTS_VERSION && Array.isArray(parsed.documents)) {
          this.cached = parsed
          return parsed
        }
      }
    } catch (err) {
      logger.warn('[Mnemon.Documents] Failed to read index.json, using empty index:', err)
    }
    const fresh: DocumentIndexFile = { version: DOCUMENTS_VERSION, documents: [] }
    this.cached = fresh
    return fresh
  }

  private persistIndex(index: DocumentIndexFile): void {
    this.cached = index
    const tmpPath = this.indexPath + '.tmp'
    fs.writeFileSync(tmpPath, JSON.stringify(index, null, 2), 'utf-8')
    fs.renameSync(tmpPath, this.indexPath)
  }

  private pathFor(record: DocumentRecord): string {
    return path.join(this.directory, record.relativePath)
  }

  /** Write the managed Markdown (with generated frontmatter) */
  private persistDocument(record: DocumentRecord, content: string): void {
    const filePath = this.pathFor(record)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const tmpPath = filePath + '.tmp'
    fs.writeFileSync(tmpPath, this.renderMarkdown(record, content), 'utf-8')
    fs.renameSync(tmpPath, filePath)
  }

  private renderMarkdown(record: DocumentRecord, content: string): string {
    return [
      '---',
      `title: ${record.title}`,
      `description: ${record.description}`,
      `id: ${record.id}`,
      `status: ${record.status}`,
      `created_at: ${record.createdAt}`,
      `updated_at: ${record.updatedAt}`,
      '---',
      '',
      content
    ].join('\n')
  }

  private view(record: DocumentRecord): DocumentView {
    const filePath = this.pathFor(record)
    let content = ''
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8')
        content = raw.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '')
      }
    } catch (err) {
      logger.warn(`[Mnemon.Documents] Failed to read document ${record.id}:`, err)
    }
    return { ...record, content }
  }

  private excerpt(title: string, description: string): string {
    const text = `${title} ${description}`.trim()
    return text.length > 120 ? text.slice(0, 120) + '…' : text
  }

  private normalizeSourcePaths(sourcePaths?: string[]): string[] {
    if (!sourcePaths) return []
    const unique = [...new Set(sourcePaths.map((p) => p.replace(/\\/g, '/')))]
    return unique.slice(0, 8)
  }
}
