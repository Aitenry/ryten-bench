/**
 * Typed failures of the local dataset adapters that feed the backup feature (exporter/importer).
 *
 * They are kept separate from the vault/backup error types because their codes are data-shape
 * codes, not storage codes. The IPC service maps them onto the stable `DataPlatformErrorCode`
 * union: an export of a dataset this build cannot produce is the caller's `invalid-argument`,
 * while a verified backup whose payloads this build cannot apply is `backup-invalid` (nothing is
 * written in that case).
 */
export type DatasetAdapterErrorCode = 'unsupported-dataset' | 'invalid-payload' | 'invalid-argument'

export class DatasetAdapterError extends Error {
  readonly code: DatasetAdapterErrorCode

  constructor(code: DatasetAdapterErrorCode, message: string) {
    super(message)
    this.name = 'DatasetAdapterError'
    this.code = code
  }
}

export function isDatasetAdapterError(value: unknown): value is DatasetAdapterError {
  return value instanceof DatasetAdapterError
}
