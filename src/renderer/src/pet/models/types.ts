/**
 * Public desktop-pet model interface.
 *
 * Imported model packages implement this contract. The
 * package format is a zip with `manifest.json` + a self-contained Three.js ES module; the
 * documented contract is in `docs/pet-models.md`.
 */
import type { PetAction, PetExpression } from '@shared/pet'

export interface PetModelContext {
  /** The transparent pet scene host (`.`pet-3d`). */
  container: HTMLDivElement
  /** Current user-selected model scale (0.3–1.0). */
  scale: number
}

export interface PetModelAdapter {
  /** Apply a persistent facial/body expression. */
  setExpression(expression: PetExpression): void
  /** Play a one-shot action, then return to the current expression/idle state. */
  playAction(action: PetAction): void
  setSleeping(sleeping: boolean): void
  setScale(scale: number): void
  resize(): void
  dispose(): void
  /** Last expression requested (used by diagnostics). */
  readonly expression: PetExpression
}

export interface PetModelFactory {
  id: string
  create(context: PetModelContext): Promise<PetModelAdapter>
}
