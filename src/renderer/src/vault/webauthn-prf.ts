/**
 * WebAuthn PRF helper for the renderer (no React, no main-process imports).
 *
 * The vault's fingerprint unlock factor is derived from the WebAuthn `prf` extension: the browser
 * (or platform authenticator) evaluates HMAC(credential secret, salt) and returns 32 bytes that only
 * this authenticator can produce. The main process turns that output into the key-encryption key
 * (`src/main/data-platform/vault/prf-key-provider.ts`); this module only talks to
 * `navigator.credentials` and returns base64url strings.
 *
 * Everything DOM-related is behind a guard so importing the module under Node (unit tests) is safe:
 * only the pure encoding helpers and the capability probe can be used there.
 *
 * Remaining work for real devices: production must pass the packaged app's relying-party id
 * explicitly (the default follows `location.hostname`), and the flows still need validation on
 * real Windows Hello / Touch ID hardware. Callers must invoke them inside a user gesture; the Vault
 * page (`pages/data/VaultView.tsx`) owns the enrollment/unlock UI built on this module, and the
 * startup splash (`components/system/StartupSplash.tsx`) reuses `assertPrf()` for the vault gate.
 */

/** The WebAuthn PRF extension always evaluates to 32 bytes. */
export const PRF_OUTPUT_BYTES = 32

/**
 * Stable failure reasons of the renderer WebAuthn flows. The Vault page maps them to translated
 * copy, so the UI never has to match on an English diagnostic string.
 */
export type PrfErrorCode =
  /** The user dismissed the platform-authenticator prompt, or it timed out. */
  | 'cancelled'
  /** The authenticator or browser cannot evaluate the PRF extension. */
  | 'unsupported'
  /** WebAuthn requires a secure context (HTTPS or localhost). */
  | 'insecure-context'
  /** The authenticator already has a credential for this account. */
  | 'already-registered'
  /** WebAuthn is not available in this environment at all. */
  | 'unavailable'
  /** Any other failure; the English `message` is for developers only. */
  | 'unknown'

/**
 * Error thrown by the WebAuthn PRF helpers. `code` is the value the UI branches on; the message is
 * an English diagnostic and never contains the PRF output or another secret.
 */
export class PrfError extends Error {
  readonly code: PrfErrorCode

  constructor(code: PrfErrorCode, message: string) {
    super(message)
    this.name = 'PrfError'
    this.code = code
  }
}

/**
 * Fixed 32-byte salt for the PRF evaluation. The authenticator derives HMAC(secret, salt), so the
 * salt used by `navigator.credentials.create` and `navigator.credentials.get` must be identical or
 * the derived KEK will never match. This value is therefore part of the on-disk format: changing it
 * would make every enrolled PRF slot permanently undecryptable.
 */
export const PRF_EVAL_SALT: Uint8Array<ArrayBuffer> = (() => {
  const label = 'rytenbench/vault/v1/prf'
  const salt = new Uint8Array(32)
  for (let index = 0; index < label.length; index += 1) {
    salt[index] = label.charCodeAt(index)
  }
  return salt
})()

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/
const RP_NAME = 'RytenBench'
const CREDENTIAL_TIMEOUT_MS = 60_000

/** Options for enrolling a new platform credential with PRF evaluation. */
export interface CreatePrfCredentialOptions {
  /**
   * Relying-party id (the app's effective domain). Defaults to `location.hostname`; production
   * builds must pass the packaged origin's domain explicitly.
   */
  readonly rpId?: string
  /** User name shown by the platform authenticator, e.g. the profile or account name. */
  readonly userName: string
}

/** Result of an enrollment: the credential to persist server-side/vault-side and its PRF output. */
export interface PrfCredentialResult {
  /** Base64url `PublicKeyCredential.rawId`. Stored in the vault slot; not secret. */
  readonly credentialId: string
  /** Base64url 32-byte PRF output. Secret-equivalent; forwarded to the main process, never stored. */
  readonly prfOutput: string
}

export interface AssertPrfOptions {
  /** Base64url credential id previously returned by `createPrfCredential`. */
  readonly credentialId: string
}

/** Result of an assertion: the PRF output for the vault's fixed evaluation salt. */
export interface PrfAssertionResult {
  readonly prfOutput: string
}

/**
 * Reports whether this client implements the WebAuthn PRF extension. Uses
 * `PublicKeyCredential.getClientCapabilities()` when available (capability names use the
 * `extension:` prefix); without that API the answer is a conservative `false`, because the
 * extension cannot be probed safely any other way.
 */
export async function isPrfAvailable(): Promise<boolean> {
  if (typeof globalThis.PublicKeyCredential === 'undefined') return false
  const credentialConstructor = globalThis.PublicKeyCredential
  if (typeof credentialConstructor.getClientCapabilities !== 'function') return false
  try {
    const capabilities = await credentialConstructor.getClientCapabilities()
    return capabilities['extension:prf'] === true
  } catch {
    return false
  }
}

/**
 * Minimal `VaultStatusDto` shape needed to decide whether a locked vault may offer fingerprint
 * unlock. Structural (not an import of the IPC type) so this module stays dependency-free and can
 * be loaded by plain Node tests.
 */
export interface PrfUnlockStatusLike {
  readonly prf: {
    /** True when a `webauthn-prf` key slot exists; reported even while the vault is locked. */
    readonly enrolled: boolean
    /** Base64url credential id enrolled for fingerprint unlock, or `null` when there is no slot. */
    readonly credentialId: string | null
  }
}

/**
 * Decides whether a locked-vault surface may offer the fingerprint action.
 *
 * The inputs are independent: capability is the renderer probe (`isPrfAvailable()`, which is async
 * and starts out inconclusive), while enrollment comes from the public `VaultStatusDto.prf` fields
 * and is readable even while the vault is locked. Only a positive capability plus an enrolled slot
 * with a credential id offers the action; an inconclusive probe, an unsupported device, a status
 * read that has not arrived yet or a vault without a PRF slot all hide it, so the passphrase form
 * is never presented as secondary.
 */
export function shouldOfferPrf(
  status: PrfUnlockStatusLike | null | undefined,
  available: boolean
): boolean {
  if (available !== true || !status) return false
  if (status.prf.enrolled !== true) return false
  return typeof status.prf.credentialId === 'string' && status.prf.credentialId.length > 0
}

/**
 * Enrolls a platform-authenticator credential with the `prf` extension and returns its id and the
 * 32-byte PRF output. The extension output of `create()` is usually only `{ enabled: true }`, so a
 * real assertion is performed right away (as the design RFC requires) to obtain the actual output.
 */
export async function createPrfCredential(
  options: CreatePrfCredentialOptions
): Promise<PrfCredentialResult> {
  const credentialConstructor = requireWebAuthn()
  const credentials = requireCredentials()
  if (
    options === null ||
    typeof options !== 'object' ||
    typeof options.userName !== 'string' ||
    options.userName.length === 0
  ) {
    throw new PrfError('unknown', 'WebAuthn PRF enrollment requires a non-empty user name.')
  }
  const rpId = options.rpId ?? defaultRpId()
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: randomBytes(32),
    rp: rpId ? { name: RP_NAME, id: rpId } : { name: RP_NAME },
    user: {
      id: randomBytes(16),
      name: options.userName,
      displayName: options.userName
    },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 }
    ],
    timeout: CREDENTIAL_TIMEOUT_MS,
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      userVerification: 'required'
    },
    extensions: { prf: { eval: { first: new Uint8Array(PRF_EVAL_SALT) } } }
  }
  let credential: Credential | null
  try {
    credential = await credentials.create({ publicKey })
  } catch (error) {
    throw describeCredentialError('registration', error)
  }
  if (!(credential instanceof credentialConstructor)) {
    throw new PrfError(
      'unknown',
      'The platform authenticator did not create a public-key credential.'
    )
  }
  const prf = credential.getClientExtensionResults().prf
  if (prf?.enabled === false) {
    throw new PrfError(
      'unsupported',
      'This platform authenticator does not support the WebAuthn PRF extension, so fingerprint unlock cannot be enabled.'
    )
  }
  const credentialId = toBase64Url(credential.rawId)
  const createdOutput = readPrfOutput(credential)
  if (createdOutput !== null) return { credentialId, prfOutput: createdOutput }
  // Browsers generally report only `enabled` from create(); run a real assertion at enrollment to
  // prove the extension works and to get the PRF output for the vault's fixed salt.
  const assertion = await assertPrf({ credentialId })
  return { credentialId, prfOutput: assertion.prfOutput }
}

/**
 * Asks the platform authenticator for an assertion and returns the 32-byte PRF output. Used to
 * unlock the vault (and once during enrollment, when `create()` does not return the output).
 */
export async function assertPrf(options: AssertPrfOptions): Promise<PrfAssertionResult> {
  requireWebAuthn()
  const credentials = requireCredentials()
  if (
    options === null ||
    typeof options !== 'object' ||
    typeof options.credentialId !== 'string' ||
    options.credentialId.length === 0
  ) {
    throw new PrfError('unknown', 'A WebAuthn PRF assertion requires a credential id.')
  }
  const credentialId = fromBase64Url(options.credentialId)
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: randomBytes(32),
    allowCredentials: [{ type: 'public-key', id: credentialId }],
    timeout: CREDENTIAL_TIMEOUT_MS,
    userVerification: 'required',
    extensions: { prf: { eval: { first: new Uint8Array(PRF_EVAL_SALT) } } }
  }
  let credential: Credential | null
  try {
    credential = await credentials.get({ publicKey })
  } catch (error) {
    throw describeCredentialError('unlock', error)
  }
  if (!credential || credential.type !== 'public-key') {
    throw new PrfError('unknown', 'The platform authenticator did not return a credential.')
  }
  const prfOutput = readPrfOutput(credential as PublicKeyCredential)
  if (prfOutput === null) {
    throw new PrfError(
      'unsupported',
      'This platform authenticator did not return a WebAuthn PRF output, so fingerprint unlock is not available for this credential.'
    )
  }
  return { prfOutput }
}

/**
 * Encodes bytes as unpadded canonical base64url. Implemented directly (instead of `btoa`) so it is
 * pure, non-DOM and byte-exact for any input length.
 */
export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let output = ''
  let index = 0
  for (; index + 3 <= view.length; index += 3) {
    const chunk = (view[index] << 16) | (view[index + 1] << 8) | view[index + 2]
    output +=
      BASE64URL_ALPHABET[(chunk >>> 18) & 63] +
      BASE64URL_ALPHABET[(chunk >>> 12) & 63] +
      BASE64URL_ALPHABET[(chunk >>> 6) & 63] +
      BASE64URL_ALPHABET[chunk & 63]
  }
  const remaining = view.length - index
  if (remaining === 1) {
    const chunk = view[index] << 16
    output += BASE64URL_ALPHABET[(chunk >>> 18) & 63] + BASE64URL_ALPHABET[(chunk >>> 12) & 63]
  } else if (remaining === 2) {
    const chunk = (view[index] << 16) | (view[index + 1] << 8)
    output +=
      BASE64URL_ALPHABET[(chunk >>> 18) & 63] +
      BASE64URL_ALPHABET[(chunk >>> 12) & 63] +
      BASE64URL_ALPHABET[(chunk >>> 6) & 63]
  }
  return output
}

/**
 * Strictly decodes unpadded base64url. Rejects illegal characters, impossible lengths and
 * non-canonical trailing bits, so a value that was not produced by `toBase64Url` is never accepted.
 */
export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string') {
    throw new Error('Invalid base64url value.')
  }
  // The empty string is the canonical encoding of zero bytes (round-trip completeness).
  if (value.length === 0) return new Uint8Array(0)
  if (!BASE64URL_RE.test(value)) {
    throw new Error('Invalid base64url value.')
  }
  if (value.length % 4 === 1) {
    throw new Error('Invalid base64url value: impossible length.')
  }
  const bytes: number[] = []
  let accumulator = 0
  let bits = 0
  for (const symbol of value) {
    const digit = BASE64URL_ALPHABET.indexOf(symbol)
    accumulator = (accumulator << 6) | digit
    bits += 6
    while (bits >= 8) {
      bits -= 8
      bytes.push((accumulator >>> bits) & 0xff)
    }
    accumulator &= bits === 0 ? 0 : (1 << bits) - 1
  }
  if (accumulator !== 0) {
    throw new Error('Invalid base64url value: non-canonical trailing bits.')
  }
  return Uint8Array.from(bytes)
}

/** Returns the constructor when WebAuthn exists in this environment, otherwise `null`. */
function webAuthnConstructor(): typeof PublicKeyCredential | null {
  if (typeof globalThis.PublicKeyCredential === 'undefined') return null
  return globalThis.PublicKeyCredential
}

function requireWebAuthn(): typeof PublicKeyCredential {
  const credentialConstructor = webAuthnConstructor()
  if (credentialConstructor === null) {
    throw new PrfError('unavailable', 'WebAuthn is not available in this environment.')
  }
  return credentialConstructor
}

function requireCredentials(): CredentialsContainer {
  if (typeof navigator === 'undefined' || !navigator.credentials) {
    throw new PrfError('unavailable', 'WebAuthn is not available in this environment.')
  }
  return navigator.credentials
}

function defaultRpId(): string | undefined {
  if (typeof location === 'undefined' || !location.hostname) return undefined
  return location.hostname
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

function toBytes(source: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (source instanceof Uint8Array) return source
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
  }
  return new Uint8Array(source)
}

/** Returns the PRF output as base64url, or `null` when the authenticator did not produce one. */
function readPrfOutput(credential: PublicKeyCredential): string | null {
  const first = credential.getClientExtensionResults().prf?.results?.first
  if (!first) return null
  const bytes = toBytes(first)
  if (bytes.length !== PRF_OUTPUT_BYTES) {
    throw new PrfError(
      'unsupported',
      `The platform authenticator returned a ${bytes.length}-byte WebAuthn PRF output; ${PRF_OUTPUT_BYTES} bytes are required.`
    )
  }
  return toBase64Url(bytes)
}

/** Maps browser WebAuthn failures (cancel, insecure context, ...) to stable error codes. */
function describeCredentialError(action: 'registration' | 'unlock', error: unknown): PrfError {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? (error as { name?: unknown }).name
      : undefined
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return new PrfError(
      'cancelled',
      'The platform authenticator prompt was cancelled or timed out. Please try again.'
    )
  }
  if (name === 'SecurityError') {
    return new PrfError(
      'insecure-context',
      'WebAuthn requires a secure context (HTTPS or localhost).'
    )
  }
  if (name === 'InvalidStateError') {
    return new PrfError(
      'already-registered',
      'The platform authenticator already has a credential for this account.'
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  return new PrfError('unknown', `The platform authenticator ${action} failed: ${message}`)
}
