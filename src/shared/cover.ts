/**
 * Shared cover geometry for documents and todos.
 * Covers use a 12:5 (2.4:1) canvas; 1200×500 is the canonical generation size.
 */
export const COVER_WIDTH = 1200
export const COVER_HEIGHT = 500
export const COVER_ASPECT = COVER_WIDTH / COVER_HEIGHT

/** Relative tolerance for model-generated covers (rounded raster dimensions are accepted). */
export const COVER_ASPECT_TOLERANCE = 0.02
