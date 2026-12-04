import logger from 'electron-log'
import { getMnemonComponent } from '../../../services/harness/mnemon-singleton'
import { startEvolutionReview } from './review'
import {
  createEvolutionRunner,
  type EvolutionAfterTurnInput,
  type EvolutionAfterTurnResult
} from './runner'
import { getEvolutionStateStore } from './state'

/**
 * Process wiring for the post-turn learning loop.
 *
 * The orchestration itself lives in `runner.ts` (no Electron/DB imports, fully testable offline);
 * this file only connects the real dependencies: the mnemon singleton, the persistent ledger and
 * the background reviewer.
 */

export type { EvolutionAfterTurnInput, EvolutionAfterTurnResult } from './runner'

const runTurn = createEvolutionRunner({
  resolveMnemon: (input) => {
    const mnemon = getMnemonComponent(input.memoryPath, input.workspaceId, input.memoryScope)
    return mnemon ? { storageRoot: mnemon.service.storageRoot } : undefined
  },
  getLedger: (storageRoot) => getEvolutionStateStore(storageRoot),
  startReview: startEvolutionReview,
  now: () => new Date(),
  log: logger
})

/**
 * Called fire-and-forget after a turn is persisted. It must never affect the turn: every failure is
 * caught inside the runner, and the review itself runs in a separate subagent session.
 */
export async function runEvolutionAfterTurn(
  input: EvolutionAfterTurnInput
): Promise<EvolutionAfterTurnResult> {
  return runTurn(input)
}
