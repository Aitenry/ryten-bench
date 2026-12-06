/**
 * Desktop-pet model packages.
 *
 * A package is a single `.zip` containing:
 *   - `manifest.json` — `{ format: "three-model", name, entry: "model.js", … }`
 *   - `model.js`      — a self-contained ES module that exports `createModel(container)`
 *
 * Imported packages are installed under `<userData>/pet-models/<id>/`. No model is loaded by
 * default; the user must import a package before the pet can render.
 * The renderer receives the module source over IPC and imports it as a blob; no filesystem path
 * crosses the process boundary.
 */
import { app, dialog } from 'electron'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'fs/promises'
import { extname, join } from 'path'
import { randomBytes } from 'crypto'
import JSZip from 'jszip'
import { mainMessages } from '../i18n'
import type { PetModelDescriptor, PetModelSummary, PetSettings } from '../../shared/pet'

const PACKAGE_FORMAT = 'three-model'
const MODEL_CODE_FILE = 'model.js'
const MANIFEST_FILE = 'manifest.json'
const META_FILE = 'meta.json'

const MAX_PACKAGE_BYTES = 64 * 1024 * 1024
const MAX_MODEL_CODE_BYTES = 16 * 1024 * 1024
const MAX_MANIFEST_BYTES = 32 * 1024
const MODEL_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

interface PackageManifest {
  format: typeof PACKAGE_FORMAT
  name: string
  entry: string
  version?: number
}

interface ModelMeta {
  id: string
  name: string
  createdAt: number
  format: typeof PACKAGE_FORMAT
}

interface LoadedModelPackage {
  manifest: PackageManifest
  code: string
  size: number
}

function modelsRoot(): string {
  return join(app.getPath('userData'), 'pet-models')
}

function modelDir(id: string): string {
  if (!MODEL_ID_RE.test(id)) throw new Error('Invalid pet model id')
  return join(modelsRoot(), id)
}

function modelCodeFile(id: string): string {
  return join(modelDir(id), MODEL_CODE_FILE)
}

function modelManifestFile(id: string): string {
  return join(modelDir(id), MANIFEST_FILE)
}

function metaFile(id: string): string {
  return join(modelDir(id), META_FILE)
}

function normalizeName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/g, ' ').trim().slice(0, 80)
  return name.length > 0 ? name : null
}

/** Parse and validate a model package archive without installing it. */
async function readModelPackage(file: string): Promise<LoadedModelPackage> {
  const info = await stat(file)
  if (!info.isFile() || info.size < 32 || info.size > MAX_PACKAGE_BYTES) {
    throw new Error('The model package is empty or larger than 64 MB')
  }

  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(await readFile(file))
  } catch {
    throw new Error('The selected file is not a valid zip package')
  }

  const manifestEntry = zip.file(MANIFEST_FILE)
  if (!manifestEntry) throw new Error('The model package is missing manifest.json')
  const manifestText = await manifestEntry.async('string')
  if (Buffer.byteLength(manifestText, 'utf8') > MAX_MANIFEST_BYTES) {
    throw new Error('The model package manifest is too large')
  }

  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(manifestText) as Record<string, unknown>
  } catch {
    throw new Error('The model package manifest is not valid JSON')
  }

  if (raw.format !== PACKAGE_FORMAT) {
    throw new Error('Unsupported pet model package format')
  }
  const name = normalizeName(raw.name)
  if (!name) throw new Error('The model package has no name')
  if (raw.entry !== MODEL_CODE_FILE) {
    throw new Error(`The model package entry must be ${MODEL_CODE_FILE}`)
  }

  const codeEntry = zip.file(MODEL_CODE_FILE)
  if (!codeEntry) throw new Error('The model package is missing model.js')
  const code = await codeEntry.async('string')
  const size = Buffer.byteLength(code, 'utf8')
  if (size === 0 || size > MAX_MODEL_CODE_BYTES) {
    throw new Error('The model package code is empty or too large')
  }

  return {
    manifest: {
      format: PACKAGE_FORMAT,
      name,
      entry: MODEL_CODE_FILE,
      ...(typeof raw.version === 'number' ? { version: raw.version } : {})
    },
    code,
    size
  }
}

async function readMeta(id: string): Promise<ModelMeta | null> {
  try {
    const raw = await readFile(metaFile(id), 'utf8')
    const parsed = JSON.parse(raw) as Partial<ModelMeta>
    if (
      typeof parsed.name !== 'string' ||
      typeof parsed.createdAt !== 'number' ||
      parsed.format !== PACKAGE_FORMAT
    ) {
      return null
    }
    return { id, name: parsed.name, createdAt: parsed.createdAt, format: PACKAGE_FORMAT }
  } catch {
    return null
  }
}

/** List installed user packages. */
export async function listPetModels(): Promise<PetModelSummary[]> {
  let entries: string[]
  try {
    const rows = await readdir(modelsRoot(), { withFileTypes: true })
    entries = rows.filter((row) => row.isDirectory()).map((row) => row.name)
  } catch {
    return []
  }

  const models: PetModelSummary[] = []
  for (const id of entries) {
    if (!MODEL_ID_RE.test(id)) continue
    try {
      const [meta, info] = await Promise.all([readMeta(id), stat(modelCodeFile(id))])
      if (!meta || !info.isFile() || info.size > MAX_MODEL_CODE_BYTES) continue
      models.push({ id, name: meta.name, size: info.size, createdAt: meta.createdAt })
    } catch {
      // Missing/broken model: skip.
    }
  }
  return models.sort((a, b) => b.createdAt - a.createdAt)
}

/** Import one `.zip` model package. Returns null when the user cancels. */
export async function importPetModel(
  owner: Electron.BrowserWindow | null
): Promise<PetModelSummary | null> {
  const copy = mainMessages().pet.models
  if (owner) {
    const confirmed = await dialog.showMessageBox(owner, {
      type: 'warning',
      buttons: [copy.codeWarningCancel, copy.codeWarningImport],
      defaultId: 0,
      cancelId: 0,
      title: copy.codeWarningTitle,
      message: copy.codeWarningTitle,
      detail: copy.codeWarningDetail
    })
    if (confirmed.response !== 1) return null
  }

  const options: Electron.OpenDialogOptions = {
    title: copy.importTitle,
    properties: ['openFile'],
    filters: [{ name: copy.packageFilter, extensions: ['zip'] }]
  }
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  const sourcePath = result.filePaths[0]
  if (extname(sourcePath).toLowerCase() !== '.zip') {
    throw new Error('Only .zip model packages are supported')
  }

  const loaded = await readModelPackage(sourcePath)
  await mkdir(modelsRoot(), { recursive: true })
  const id = `model-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
  const dir = modelDir(id)
  await mkdir(dir, { recursive: true })
  const createdAt = Date.now()
  const meta: ModelMeta = { id, name: loaded.manifest.name, createdAt, format: PACKAGE_FORMAT }
  try {
    await writeFile(modelCodeFile(id), loaded.code, 'utf8')
    await writeFile(modelManifestFile(id), `${JSON.stringify(loaded.manifest, null, 2)}\n`, 'utf8')
    await writeFile(metaFile(id), JSON.stringify(meta, null, 2), 'utf8')
    return { id, name: meta.name, size: loaded.size, createdAt }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export async function deletePetModel(id: string): Promise<void> {
  if (!MODEL_ID_RE.test(id)) throw new Error('Invalid pet model id')
  await rm(modelDir(id), { recursive: true, force: true })
}

/** Resolve the active model. Returns null when no user-imported package is selected or valid. */
export async function resolvePetModel(settings: PetSettings): Promise<PetModelDescriptor | null> {
  const id = settings.modelId
  if (!id || !MODEL_ID_RE.test(id)) return null
  const meta = await readMeta(id)
  if (!meta) return null
  try {
    const info = await stat(modelCodeFile(id))
    if (info.isFile() && info.size <= MAX_MODEL_CODE_BYTES) {
      return { kind: 'package', id, name: meta.name }
    }
  } catch {
    // Missing model file: no model can be loaded.
  }
  return null
}

/** Read the active model module source for the renderer. */
export async function readPetModel(descriptor: PetModelDescriptor): Promise<string> {
  const code = await readFile(modelCodeFile(descriptor.id), 'utf8')
  if (Buffer.byteLength(code, 'utf8') > MAX_MODEL_CODE_BYTES) {
    throw new Error('The pet model package is too large')
  }
  return code
}
