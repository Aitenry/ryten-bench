/**
 * Knowledge-graph build configuration contract.
 *
 * The chunk size is user-configurable (Settings -> Graph) and also accepted as an override on the
 * `notes:graph-build-start` IPC channel, which plugins, tooling and renderer devtools can reach. The
 * renderer input enforces the range below, but the main process must not trust caller-supplied
 * numbers: a too-small value used to produce unbounded chunks (NOTES-07/PERF-03) and a non-advancing
 * character splitter (PERF-04). This module is the single source of truth for the main-process
 * bounds and the normalization used at the IPC boundary.
 */

/** Smallest chunk size the graph builder accepts from settings/IPC. */
export const GRAPH_MAX_CHUNK_SIZE_MIN = 500

/** Largest chunk size the graph builder accepts from settings/IPC. */
export const GRAPH_MAX_CHUNK_SIZE_MAX = 20_000

/** Default number of characters per Markdown chunk. */
export const GRAPH_MAX_CHUNK_SIZE_DEFAULT = 2_000

/**
 * Normalizes a caller-supplied `maxChunkSize`:
 * - absent / non-numeric / non-finite values fall back to the default;
 * - finite values are floored and clamped into `[GRAPH_MAX_CHUNK_SIZE_MIN, GRAPH_MAX_CHUNK_SIZE_MAX]`.
 *
 * Never throws: the graph-build IPC handler reports failures through its progress/error events, so a
 * bad override should degrade to a safe value instead of aborting the user's build.
 */
export function normalizeMaxChunkSize(value: unknown): number {
  const requested =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.floor(value)
      : GRAPH_MAX_CHUNK_SIZE_DEFAULT
  return Math.min(GRAPH_MAX_CHUNK_SIZE_MAX, Math.max(GRAPH_MAX_CHUNK_SIZE_MIN, requested))
}
