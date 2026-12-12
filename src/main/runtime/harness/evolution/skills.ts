import * as fs from 'fs'
import * as path from 'path'
import { SKILL_FILE } from '../../../../shared/plugin/package'

/**
 * Agent-managed skills (procedural memory).
 *
 * The wire format is the one the harness already reads: one directory per skill under the skills
 * root, with `SKILL.md` at its top and YAML frontmatter carrying `name` and `description`
 * (see runtime/harness/skills-core.ts). This store only adds what self-authoring needs:
 * deterministic slugs, size/frontmatter validation, a security scan hook, atomic writes and a
 * version bump on patch.
 *
 * Why a separate store instead of writing files from the tool: every guard (path containment,
 * "only touch directories that contain SKILL.md", body cap) lives in one place, and the review
 * agent and the main agent cannot drift apart.
 *
 * `scan` is injected rather than imported so this file stays dependency-free for the offline test
 * suite; the app passes the memory/skill security scanner.
 */

export interface SkillRecord {
  /** Directory name (stable id). */
  id: string
  name: string
  description: string
  version: string
  body: string
  createdAt?: string
  updatedAt?: string
}

export interface SkillScanFinding {
  code: string
  evidence?: string
}

export interface SkillScanResult {
  safe: boolean
  findings: SkillScanFinding[]
}

export type SkillScanner = (text: string) => SkillScanResult

export interface SkillStoreOptions {
  root?: string
  scan?: SkillScanner
  maxBodyChars?: number
}

export type SkillWriteResult =
  { ok: true; id: string; message: string } | { ok: false; error: string }

/** Same budget the loader uses when it returns a skill body to the model. */
const DEFAULT_MAX_BODY_CHARS = 32_000

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

/** A directory name that can be joined safely under the skills root. */
function isSafeDirName(value: string): boolean {
  return (
    !!value &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('\0')
  )
}

interface Frontmatter {
  name?: string
  description?: string
  version?: string
  createdAt?: string
  updatedAt?: string
}

function parseFrontmatter(raw: string): { meta: Frontmatter; body: string } {
  const match = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/)
  if (!match) return { meta: {}, body: raw.trim() }
  const block = match[1]
  const read = (key: string): string | undefined => {
    const found = block.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
    return found?.[1]?.trim()
  }
  return {
    meta: {
      name: read('name'),
      description: read('description'),
      version: read('version'),
      createdAt: read('created_at'),
      updatedAt: read('updated_at')
    },
    body: raw.slice(match[0].length).trim()
  }
}

function bumpPatch(version: string): string {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return '1.0.1'
  return `${parts[0]}.${parts[1]}.${(parts[2] ?? 0) + 1}`
}

function renderSkill(input: {
  name: string
  description: string
  version: string
  createdAt: string
  updatedAt: string
  body: string
}): string {
  return [
    '---',
    `name: ${input.name}`,
    `description: ${input.description}`,
    `version: ${input.version}`,
    `created_at: ${input.createdAt}`,
    `updated_at: ${input.updatedAt}`,
    '---',
    '',
    input.body.trim(),
    ''
  ].join('\n')
}

export class SkillStore {
  private readonly root?: string
  private readonly scan?: SkillScanner
  private readonly maxBodyChars: number

  constructor(options: SkillStoreOptions = {}) {
    this.root = options.root ? path.resolve(options.root) : undefined
    this.scan = options.scan
    this.maxBodyChars = options.maxBodyChars ?? DEFAULT_MAX_BODY_CHARS
  }

  available(): boolean {
    return !!this.root
  }

  /** All skills currently on disk (unreadable entries are skipped, like the loader). */
  list(): SkillRecord[] {
    if (!this.root) return []
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true })
    } catch {
      return []
    }
    const skills: SkillRecord[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      // Read by the real directory name, not its slug: hand-written skills may use any directory
      // name the loader accepts.
      const record = this.readDir(entry.name)
      if (record) skills.push(record)
    }
    return skills.sort((a, b) => a.id.localeCompare(b.id))
  }

  /**
   * Resolves a skill by exact directory name first, then by slug. The exact pass keeps existing
   * hand-written directories (`my-skill`, `Some_Skill`) reachable and patchable; the slug pass
   * lets the model pass a human name ("K8s Deploy").
   */
  read(nameOrId: string): SkillRecord | null {
    const value = (nameOrId ?? '').trim()
    if (!value) return null
    return this.readDir(value) ?? this.readDir(slugify(value))
  }

  private readDir(dirName: string): SkillRecord | null {
    if (!this.root || !isSafeDirName(dirName)) return null
    const id = dirName
    const file = path.join(this.root, id, SKILL_FILE)
    try {
      if (!fs.existsSync(file)) return null
      const raw = fs.readFileSync(file, 'utf-8')
      const { meta, body } = parseFrontmatter(raw)
      return {
        id,
        name: meta.name || id,
        description: meta.description || '',
        version: meta.version || '1.0.0',
        body,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt
      }
    } catch {
      return null
    }
  }

  create(input: { name: string; description: string; body: string }): SkillWriteResult {
    if (!this.root) return { ok: false, error: 'skills directory is not configured' }
    const id = slugify(input.name ?? '')
    if (!id) {
      return {
        ok: false,
        error: 'skill name must contain at least one letter or digit (e.g. "k8s-deploy")'
      }
    }
    const description = this.normalizeDescription(input.description)
    if (typeof description !== 'string') return { ok: false, error: description.error }
    const body = (input.body ?? '').trim()
    const bodyError = this.validateBody(body)
    if (bodyError) return { ok: false, error: bodyError }

    const existing = this.read(id)
    if (existing) {
      return {
        ok: false,
        error: `skill "${id}" already exists; use action="patch" to improve it instead of creating a duplicate`
      }
    }

    const now = new Date().toISOString()
    const content = renderSkill({
      name: id,
      description,
      version: '1.0.0',
      createdAt: now,
      updatedAt: now,
      body
    })
    const scanError = this.scanOrError(content)
    if (scanError) return { ok: false, error: scanError }

    const target = this.targetOf(id)
    if (!target) return { ok: false, error: 'invalid skill path' }
    try {
      fs.mkdirSync(target, { recursive: true })
      this.atomicWrite(path.join(target, SKILL_FILE), content)
    } catch (err) {
      return { ok: false, error: `failed to write skill: ${(err as Error).message}` }
    }
    return { ok: true, id, message: `created skill "${id}" (${body.length} chars)` }
  }

  patch(input: {
    name: string
    oldText: string
    newText: string
    replaceAll?: boolean
  }): SkillWriteResult {
    if (!this.root) return { ok: false, error: 'skills directory is not configured' }
    const record = this.read(input.name ?? '')
    if (!record) {
      return {
        ok: false,
        error: `skill "${input.name ?? ''}" not found; use action="list" to see the exact ids`
      }
    }
    const id = record.id

    const oldText = input.oldText ?? ''
    const newText = input.newText ?? ''
    if (!oldText.trim()) return { ok: false, error: 'old_text is required' }
    if (!newText.trim()) return { ok: false, error: 'new_text is required' }

    const occurrences = countOccurrences(record.body, oldText)
    if (occurrences === 0) {
      return {
        ok: false,
        error: `old_text was not found in skill "${id}"; read it again and pass an exact excerpt`
      }
    }
    if (occurrences > 1 && !input.replaceAll) {
      return {
        ok: false,
        error: `old_text appears ${occurrences} times in skill "${id}"; pass a longer unique excerpt or replace_all=true`
      }
    }

    const body = input.replaceAll
      ? record.body.split(oldText).join(newText)
      : record.body.replace(oldText, newText)
    const bodyError = this.validateBody(body.trim())
    if (bodyError) return { ok: false, error: bodyError }

    const now = new Date().toISOString()
    const content = renderSkill({
      name: record.name,
      description: record.description,
      version: bumpPatch(record.version),
      createdAt: record.createdAt ?? now,
      updatedAt: now,
      body
    })
    const scanError = this.scanOrError(content)
    if (scanError) return { ok: false, error: scanError }

    const target = this.targetOf(id)
    if (!target) return { ok: false, error: 'invalid skill path' }
    try {
      this.atomicWrite(path.join(target, SKILL_FILE), content)
    } catch (err) {
      return { ok: false, error: `failed to write skill: ${(err as Error).message}` }
    }
    return { ok: true, id, message: `patched skill "${id}" (version ${bumpPatch(record.version)})` }
  }

  remove(input: { name: string }): SkillWriteResult {
    if (!this.root) return { ok: false, error: 'skills directory is not configured' }
    const record = this.read(input.name ?? '')
    if (!record) return { ok: false, error: `skill "${input.name ?? ''}" not found` }
    const id = record.id
    const target = this.targetOf(id)
    if (!target) return { ok: false, error: 'invalid skill path' }
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch (err) {
      return { ok: false, error: `failed to delete skill: ${(err as Error).message}` }
    }
    return { ok: true, id, message: `deleted skill "${id}"` }
  }

  // --------------------------------------------------------------------------
  // Internal
  // --------------------------------------------------------------------------

  private normalizeDescription(value: string): string | { error: string } {
    const description = (value ?? '').replace(/\s+/g, ' ').trim()
    if (!description) return { error: 'description is required (one line: when to use this skill)' }
    if (description.length > 300) {
      return { error: 'description must be at most 300 characters' }
    }
    return description
  }

  private validateBody(body: string): string | null {
    if (!body) return 'body is required (steps, pitfalls, verification)'
    if (body.length > this.maxBodyChars) {
      return `body is too long (${body.length} > ${this.maxBodyChars} chars); keep a skill procedural and move reference material into its own document`
    }
    if (!/^#\s+/m.test(body)) {
      return 'body must start with a Markdown heading (e.g. "# K8s deploy")'
    }
    return null
  }

  private scanOrError(content: string): string | null {
    if (!this.scan) return null
    const result = this.scan(content)
    if (result.safe) return null
    const findings = result.findings
      .slice(0, 5)
      .map((finding) => `${finding.code}${finding.evidence ? ` (${finding.evidence})` : ''}`)
      .join('; ')
    return `security scan rejected the skill: ${findings}`
  }

  private targetOf(id: string): string | null {
    if (!this.root || !id) return null
    const target = path.resolve(this.root, id)
    const rootWithSeparator = `${this.root}${path.sep}`
    return target.startsWith(rootWithSeparator) ? target : null
  }

  private atomicWrite(file: string, content: string): void {
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, content, 'utf-8')
    fs.renameSync(tmp, file)
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}
