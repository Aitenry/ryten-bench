/**
 * File change view types.
 *
 * The source of truth lives in the main process (`src/main/workspace/file-change-core.ts` and
 * `file-history.ts`); this module only forwards them, so the renderer does not keep a second
 * definition that drifts from the main process; cross-process DTOs are centralized in
 * `src/shared/harness/types.ts`.
 */
export type {
  FileChangeView,
  ChangeContentResult,
  RevertChangeResult,
  ApplyReviewResult,
  ApplyReviewInput,
  KeepChangesResult,
  PendingChangesResult,
  FileChangesResult,
  RevertChangeOptions
} from '../../../../shared/harness/types'
