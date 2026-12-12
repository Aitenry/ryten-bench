/**
 * File names that make up a plugin package or a workshop draft.
 *
 * These names are read by five independent subsystems — the installer, the scanner, the workshop
 * builder, the verifier and the hub source resolver — and a rename that missed one of them
 * produced failures that look unrelated ("install succeeded but the scanner cannot see it",
 * "verify passed but loading fails"). Keep the names here so a rename is one edit.
 */

/** Manifest of an installed plugin package (`<plugin>/plugin.json`). */
export const PLUGIN_MANIFEST_FILE = 'plugin.json'

/** Workshop draft manifest (`<draft>/workshop.json`). */
export const WORKSHOP_MANIFEST_FILE = 'workshop.json'

/** Compiled main-process entry of a plugin package. */
export const PLUGIN_MAIN_FILE = 'main.cjs'

/** Skill instructions file (`<skill>/SKILL.md`). */
export const SKILL_FILE = 'SKILL.md'
