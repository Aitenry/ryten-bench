/**
 * Card virtual-body skeleton layout.
 *
 * Width patterns cycle so any card height can be filled; the gap between lines is 1 unit and
 * the gap between paragraphs is 1.5 units. The layout is fitted to the measured filler height:
 * the unit is chosen so the skeleton fills the height exactly (no clipped extra lines and no
 * blank tail).
 */
export const CARD_SKELETON_LINE_HEIGHT = 4
export const CARD_SKELETON_LINE_GAP = 4
export const CARD_SKELETON_PARAGRAPH_GAP_RATIO = 1.5
export const PAPER_SKELETON_LINE_HEIGHT = 3
export const PAPER_SKELETON_LINE_GAP = 2

export const CARD_PARAGRAPHS: ReadonlyArray<ReadonlyArray<number>> = [
  [96, 88, 64],
  [92, 84, 58],
  [95, 90, 76, 52],
  [90, 82, 66],
  [97, 86, 60],
  [93, 80, 70, 48],
  [95, 88, 62],
  [91, 78, 56],
  [94, 86, 58]
]

export const FOLDER_PARAGRAPHS: ReadonlyArray<ReadonlyArray<number>> = [
  [94, 82, 58],
  [90, 78, 64],
  [96, 86, 72, 50],
  [88, 76, 58],
  [92, 80, 55]
]

export interface CardSkeletonLayout {
  paragraphs: number[][]
  lineGap: number
  paragraphGap: number
}

export interface SkeletonFitOptions {
  widths: ReadonlyArray<ReadonlyArray<number>>
  lineHeight: number
  lineGap: number
  paragraphGapRatio?: number
}

function prefixParagraphs(
  lineCount: number,
  widths: ReadonlyArray<ReadonlyArray<number>>
): number[][] {
  const paragraphs: number[][] = []
  let remaining = lineCount
  let patternIndex = 0
  while (remaining > 0) {
    const pattern = widths[patternIndex % widths.length]
    const take = Math.min(pattern.length, remaining)
    paragraphs.push(pattern.slice(0, take))
    remaining -= take
    patternIndex += 1
  }
  return paragraphs
}

function countGaps(paragraphs: number[][]): { lineGaps: number; paragraphGaps: number } {
  let lineGaps = 0
  for (const lines of paragraphs) lineGaps += Math.max(0, lines.length - 1)
  return { lineGaps, paragraphGaps: Math.max(0, paragraphs.length - 1) }
}

export function buildSkeletonLayout(
  height: number,
  options: SkeletonFitOptions
): CardSkeletonLayout | null {
  const gapRatio = options.paragraphGapRatio ?? CARD_SKELETON_PARAGRAPH_GAP_RATIO
  if (!Number.isFinite(height) || height < options.lineHeight) return null
  let bestLineCount = 0
  let bestScore = Number.POSITIVE_INFINITY
  let lineCount = 0
  let lineGaps = 0
  let paragraphGaps = 0
  let patternParagraph = 0
  let lineIndex = 0
  for (let guard = 0; guard < 256; guard += 1) {
    const startsParagraph = lineIndex === 0
    const nextLineGaps = lineGaps + (lineCount > 0 && !startsParagraph ? 1 : 0)
    const nextParagraphGaps = paragraphGaps + (lineCount > 0 && startsParagraph ? 1 : 0)
    const unitCount = nextLineGaps + nextParagraphGaps * gapRatio
    const nextLineCount = lineCount + 1
    const fixedHeight = nextLineCount * options.lineHeight
    if (fixedHeight > height + 0.01) break
    if (unitCount > 0) {
      const lineGap = (height - fixedHeight) / unitCount
      if (lineGap < options.lineGap * 0.25) break
      const score = Math.abs(lineGap - options.lineGap)
      if (score < bestScore) {
        bestScore = score
        bestLineCount = nextLineCount
      }
    } else if (bestLineCount === 0) {
      bestLineCount = 1
    }
    lineCount = nextLineCount
    lineGaps = nextLineGaps
    paragraphGaps = nextParagraphGaps
    const pattern = options.widths[patternParagraph % options.widths.length]
    lineIndex += 1
    if (lineIndex >= pattern.length) {
      lineIndex = 0
      patternParagraph += 1
    }
  }
  if (bestLineCount === 0) bestLineCount = 1
  const paragraphs = prefixParagraphs(bestLineCount, options.widths)
  const gaps = countGaps(paragraphs)
  const unitCount = gaps.lineGaps + gaps.paragraphGaps * gapRatio
  const lineGap =
    unitCount > 0
      ? Math.max(0, (height - bestLineCount * options.lineHeight) / unitCount)
      : options.lineGap
  return {
    paragraphs,
    lineGap,
    paragraphGap: lineGap * gapRatio
  }
}

export function buildCardSkeletonLayout(height: number): CardSkeletonLayout | null {
  return buildSkeletonLayout(height, {
    widths: CARD_PARAGRAPHS,
    lineHeight: CARD_SKELETON_LINE_HEIGHT,
    lineGap: CARD_SKELETON_LINE_GAP
  })
}

export function buildPaperSkeletonLayout(height: number): CardSkeletonLayout | null {
  return buildSkeletonLayout(height, {
    widths: FOLDER_PARAGRAPHS,
    lineHeight: PAPER_SKELETON_LINE_HEIGHT,
    lineGap: PAPER_SKELETON_LINE_GAP
  })
}
