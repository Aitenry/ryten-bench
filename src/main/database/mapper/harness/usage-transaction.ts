/**
 * Transactional write core for `harness_dialogue_usage` (`assistant.usage`).
 *
 * Kept separate from `mapper/harness/harness.ts` so it can be exercised by the plain Node test
 * runner against an in-memory PGlite database (this module imports no Electron / app-global ORM).
 * The table is written through SQL because the harness schema modules use extensionless imports,
 * which the plain Node runner cannot resolve; the column names below mirror
 * `src/main/database/schema/harness/harness.ts`.
 *
 * ## Recording semantics
 *
 * `assistant.usage` is append-only: the schema allows at most one usage row per assistant reply
 * (`dialogue_id` is unique) and the row is never updated after it is written. The insert and its
 * outbox row therefore commit in one transaction, and an insert that is skipped by the unique
 * constraint (a repeated write for the same reply) records nothing: a re-run of the same turn
 * accounting can never double count.
 *
 * `options.record` defaults to `true`; the mapper passes the edition-gated `recordingEnabled`, so a
 * pristine build writes only the domain row. The local-change hook is notified **after** the commit.
 */
import { sql } from 'drizzle-orm'
import type { Orm } from '../../orm'
import type { ChangeRecorder } from '../../../data-platform/app/change-recorder.ts'
import { notifyLocalChange } from '../../../data-platform/local-change.ts'
import { recordUsageUpsertInTransaction } from './assistant-record.ts'

/** Edition gate shared by every harness write core: `record: false` is what a pristine build passes. */
export interface UsageWriteOptions {
  /** Whether the write should append the outbox row (defaults to true). */
  record?: boolean
}

/**
 * Input of a new usage row: the same shape the mapper's `addDialogueUsage` accepts, with the
 * timestamps/id left to the database and `provider_id` kept as the local snapshot column.
 */
export interface AddDialogueUsageInput {
  workspace_id: number
  topic_id: number
  dialogue_id: number
  provider_id: number | null
  provider: string | null
  model: string | null
  input_tokens: number | null
  output_tokens: number | null
  total_tokens: number | null
  calls: number | null
  usage_metadata: string | null
}

/**
 * Inserts one usage row and records its canonical outbox row in the same transaction.
 *
 * Returns the new `harness_dialogue_usage.id`, or `null` when the row was skipped because the reply
 * already has a usage row (the schema's unique `dialogue_id`): in that case nothing is recorded, so
 * replaying a turn accounting cannot append a second change for the same reply.
 */
export async function addDialogueUsageTx(
  db: Orm,
  recorder: ChangeRecorder,
  usage: AddDialogueUsageInput,
  options: UsageWriteOptions = {}
): Promise<number | null> {
  let recorded = false
  let created: number | null = null
  created = await db.transaction(async (tx) => {
    const inserted = await tx.execute(sql`
      insert into harness_dialogue_usage
        (workspace_id, topic_id, dialogue_id, provider_id, provider, model,
         input_tokens, output_tokens, total_tokens, calls, usage_metadata)
      values
        (${usage.workspace_id}, ${usage.topic_id}, ${usage.dialogue_id}, ${usage.provider_id},
         ${usage.provider}, ${usage.model}, ${usage.input_tokens}, ${usage.output_tokens},
         ${usage.total_tokens}, ${usage.calls}, ${usage.usage_metadata})
      on conflict (dialogue_id) do nothing
      returning id
    `)
    const row = (inserted.rows as Array<{ id: number }>)[0]
    if (!row) return null
    if (options.record !== false) {
      recorded = await recordUsageUpsertInTransaction(tx, recorder, row.id)
    }
    return row.id
  })
  // Notify only after the commit: a skipped/rolled-back write must not request a push.
  if (recorded) notifyLocalChange()
  return created
}
