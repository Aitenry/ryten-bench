import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from '@codemirror/view'
import { getChunks, type Chunk } from '@codemirror/merge'
import type { Extension } from '@codemirror/state'

/**
 * Per-hunk accept/reject buttons for the diff view — anchored to the **top-right corner of each
 * hunk** and shown only while the pointer is over that hunk's changed region.
 *
 * Background (audit U04/U05): the old buttons were two 18px icon-only squares absolutely
 * positioned over `.cm-gutters`, i.e. on top of the line numbers and the fold gutter. They covered
 * the numbers and were almost invisible until hovered.
 *
 * Current design (chosen UI, option B): every hunk gets a small icon-only toolbar pinned to the
 * hunk's first line at the right edge of the content area. The toolbar is hidden by default and
 * fades in when the mouse enters the hunk's **changed region** (the deleted chunk / changed line),
 * so it never covers code the user is not looking at. No text labels: the icons match the toolbar
 * above the editor and their tooltips/aria labels carry the full meaning.
 *
 * Details that must hold:
 * - Buttons listen on `mousedown`, not `click`: this matches CodeMirror's own implementation and
 *   fires before the cursor/selection update; otherwise the click moves the cursor first and the
 *   hunk is then looked up at the new position, so you may act on a different hunk than the one
 *   clicked;
 * - **The layer is anchored to the editor's top-left corner, so every vertical position must be
 *   viewport-relative.** `BlockInfo.top` is document-relative and moves with scrolling, so pure
 *   insertions (which have no `.cm-deletedChunk` DOM) are converted with
 *   `view.documentTop + block.top - editorRect.top`; mixing the two coordinate systems used to
 *   paint their buttons at the wrong place after scrolling (audit U04);
 * - Hover hit-testing uses the measured hunk extents (viewport-relative), not DOM targets: a hunk
 *   can be a deleted-chunk widget, a changed line or an insertion, and only the measured box is
 *   common to all three;
 * - The toolbar stays visible while the pointer is over the toolbar itself (moving from the
 *   changed line to the buttons must not hide them) and for keyboard focus (`focusin`), since the
 *   buttons are tabbable;
 * - **Recompute top on every geometry change**: collapsing unchanged regions
 *   (collapseUnchanged), wrapping, font loading, and panel width changes all alter line heights,
 *   so cached coordinates drift;
 * - Recomputes must be batched through `requestAnimationFrame`: `update()` runs several times per
 *   input, and reading geometry synchronously each time forces a reflow (visibly janky on long
 *   documents);
 * - Dense hunks: toolbars are pushed apart vertically (never stacked on top of each other) while
 *   preserving hunk order; a group near the viewport top may be clipped by the layer, which is
 *   preferable to overlapping toolbars where a click would hit the neighbour.
 */

/** Toolbar height (px): two icon buttons separated by a divider */
const BUTTON_SIZE = 26
/** Minimum separation between two toolbars when two hunks are very close */
const MIN_GAP = 4

/** remixicon check-line / close-line (viewBox 24, same-named components in @remixicon/react) */
const ICON_CHECK_D =
  'M9.9997 15.1709L19.1921 5.97852L20.6063 7.39273L9.9997 17.9993L3.63574 11.6354L5.04996 10.2212L9.9997 15.1709Z'
const ICON_CLOSE_D =
  'M11.9997 10.5865L16.9495 5.63672L18.3637 7.05093L13.4139 12.0007L18.3637 16.9504L16.9495 18.3646L11.9997 13.4149L7.04996 18.3646L5.63574 16.9504L10.5855 12.0007L5.63574 7.05093L7.04996 5.63672L11.9997 10.5865Z'

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface ChunkActionOptions {
  /** Tooltip/aria text for the accept button ("keep this change …") */
  acceptLabel: string
  /** Tooltip/aria text for the reject button ("revert this change …") */
  rejectLabel: string
  /** On accept: receives this hunk's start position in the **current document** */
  onAccept: (pos: number) => void
  /** On reject: same as above */
  onReject: (pos: number) => void
}

/** Build a remixicon-style inline SVG (same approach as the fold gutter) */
function remixicon(pathD: string, size = 14): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'currentColor')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', pathD)
  svg.appendChild(path)
  return svg
}

/** Vertical extent of one hunk (relative to the editor's top-left corner) */
interface ItemBox {
  top: number
  height: number
  pos: number
}

/**
 * Get the **deleted chunk element** for a hunk (content unique to document A renders on the
 * `.cm-deletedChunk` block-level widget).
 *
 * How to find it: the widget's left edge is chunk.fromB (block-level widgets have side -1), so
 * look it up in reverse from fromB with `posAtDOM`; the start position falls inside the widget's
 * root element. Returns null on a miss (the hunk has no deleted content, or the view is not laid
 * out yet), and the caller falls back to the block geometry from `lineBlockAt`.
 */
function deletedChunkDomAt(view: EditorView, pos: number): HTMLElement | null {
  const start = view.domAtPos(pos)
  const node = start.node
  const element =
    node.nodeType === 1 ? (node as HTMLElement) : ((node.parentElement as HTMLElement) ?? null)
  return element?.closest('.cm-deletedChunk') ?? null
}

/**
 * Measure the vertical position of every hunk, **in the layer's coordinate system**
 * (the editor's top-left corner).
 *
 * Positions in document B use `lineBlockAt` (document coordinates, so converted with
 * `documentTop`); content unique to document A (deletions) renders on the `.cm-deletedChunk`
 * block-level widget, whose height lineBlockAt cannot measure — only the widget's own rect
 * (already screen coordinates) works. This is exactly what makes the toolbar align with the first
 * line of the deleted chunk.
 */
function measureItems(view: EditorView): ItemBox[] {
  const result = getChunks(view.state)
  if (!result || result.chunks.length === 0) return []
  const editorRect = view.dom.getBoundingClientRect()
  const items: ItemBox[] = []
  for (const chunk of result.chunks) {
    const pos = chunk.fromB
    let box: { top: number; height: number } | null = null
    const chunkDom = deletedChunkDomAt(view, pos)
    if (chunkDom) {
      const rect = chunkDom.getBoundingClientRect()
      box = { top: rect.top - editorRect.top, height: rect.height }
    }
    if (!box) {
      const block = view.lineBlockAt(Math.min(pos, view.state.doc.length))
      // BlockInfo.top is document-relative while the layer is viewport-anchored: convert it.
      box = { top: view.documentTop + block.top - editorRect.top, height: block.height }
    }
    items.push({ ...box, pos })
  }
  return items
}

/**
 * Compress the measured vertical extents into non-overlapping toolbar positions.
 *
 * When hunks are dense (a dozen changed lines in a row, or two hunks adjacent after folding) the
 * toolbars pile up and which one you hit is luck. Only **minimal pushing** is applied: working from
 * bottom to top, keep at least one toolbar height between neighbours, and preserve hunk order
 * (otherwise the visual "previous / next hunk" order would lie).
 *
 * A dense group near the viewport top can push the upper toolbars above the editor's top edge; the
 * layer clips them (`overflow: hidden`), which is preferable to folding them onto each other — an
 * overlapping toolbar would silently trigger the neighbour's hunk.
 */
function layoutItems(items: ItemBox[]): { top: number; pos: number }[] {
  const sorted = [...items].sort((a, b) => a.top - b.top)
  const placed: { top: number; pos: number }[] = []
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const item = sorted[i]
    const next = placed[0]
    const limit =
      next && next.top - item.top < BUTTON_SIZE + MIN_GAP
        ? next.top - BUTTON_SIZE - MIN_GAP
        : item.top
    placed.unshift({ top: Math.min(item.top, limit), pos: item.pos })
  }
  return placed
}

/** Create an icon button (focusable, mousedown activation) */
function makeButton(args: {
  name: 'accept' | 'reject'
  label: string
  icon: string
  getPos: () => number
  onAction: (pos: number) => void
  schedule: () => void
}): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.name = args.name
  button.className = `cm-chunkAction cm-chunkAction-${args.name}`
  button.dataset.chunkAction = args.name
  button.title = args.label
  button.setAttribute('aria-label', args.label)
  // Keyboard users can reach the per-hunk actions: the layer is not part of the editor's tab
  // order, so the buttons are made tabbable explicitly (audit U05).
  button.tabIndex = 0
  button.appendChild(remixicon(args.icon))

  const activate = (): void => {
    const pos = args.getPos()
    if (!Number.isFinite(pos)) return
    args.onAction(pos)
    args.schedule()
  }

  button.addEventListener('mousedown', (event) => {
    // Matches CodeMirror's own implementation: act on mousedown so the click does not move the
    // cursor first. Also prevent the default so the editor does not lose focus/selection from it.
    event.preventDefault()
    event.stopPropagation()
    activate()
  })
  // Browsers may not dispatch mousedown for touch/pen input (or dispatch it late); keep this
  // interaction from reaching the editor
  button.addEventListener('pointerdown', (event) => {
    event.stopPropagation()
  })
  // Same activation for keyboard users (Enter/Space on a focused button)
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    activate()
  })
  return button
}

/**
 * Build the per-hunk "revert / keep" hover toolbar extension.
 *
 * The labels and callbacks passed in stay stable for the extension's lifetime (the caller pins them
 * with useMemo + ref), so no dynamic reconfiguration happens here: switching language rebuilds the
 * whole diff view (it depends on t).
 */
export function chunkActionGutter(options: ChunkActionOptions): Extension {
  const build = (view: EditorView): PluginValue => {
    const layer = document.createElement('div')
    layer.className = 'cm-chunkActionLayer'
    // The empty layer does not intercept events: only the toolbars themselves consume mousedown
    layer.style.pointerEvents = 'none'

    /**
     * Mounted on `.cm-editor`, with the editor's top-left corner as origin.
     *
     * Note: CodeMirror 6's ViewPlugin does **not** automatically insert a value's `dom` into the
     * editor (older docs claimed so; 6.43's PluginInstance does not read `value.dom`). So
     * `appendChild` here and remove it in destroy, otherwise plugin rebuilds leave ghost layers.
     */
    view.dom.appendChild(layer)

    let frame: number | null = null
    /** Reused group nodes: rebuilding every DOM node per paint caused flicker and dropped focus */
    let groups: HTMLDivElement[] = []
    /** Hunk extents from the last paint, used for hover hit-testing (viewport-relative) */
    let hoverBoxes: ItemBox[] = []
    /** Position (chunk.fromB) whose toolbar is currently visible, null = all hidden */
    let visiblePos: number | null = null

    /** Show the toolbar of one hunk (or hide all with null); no-op when unchanged */
    const setVisible = (pos: number | null): void => {
      if (visiblePos === pos) return
      visiblePos = pos
      for (const group of groups) {
        group.dataset.visible = Number(group.dataset.chunkPos) === pos ? '1' : '0'
      }
    }

    /** Create one hunk's toolbar; its position is read live from `dataset` on activation */
    const createGroup = (pos: number): HTMLDivElement => {
      const group = document.createElement('div')
      group.className = 'cm-chunkActionGroup'
      group.dataset.chunkPos = String(pos)
      group.dataset.visible = '0'
      const posOf = (): number => Number(group.dataset.chunkPos ?? '0')
      const divider = document.createElement('span')
      divider.className = 'cm-chunkActionDivider'
      divider.setAttribute('aria-hidden', 'true')
      group.appendChild(
        makeButton({
          name: 'reject',
          label: options.rejectLabel,
          icon: ICON_CLOSE_D,
          getPos: posOf,
          onAction: options.onReject,
          schedule
        })
      )
      group.appendChild(divider)
      group.appendChild(
        makeButton({
          name: 'accept',
          label: options.acceptLabel,
          icon: ICON_CHECK_D,
          getPos: posOf,
          onAction: options.onAccept,
          schedule
        })
      )
      // Moving from the changed line onto the toolbar must keep it visible; keyboard focus must
      // reveal it too (the buttons are tabbable).
      group.addEventListener('pointerenter', () => {
        setVisible(posOf())
      })
      group.addEventListener('focusin', () => {
        setVisible(posOf())
      })
      group.addEventListener('focusout', (event) => {
        if (!group.contains(event.relatedTarget as Node | null)) setVisible(null)
      })
      return group
    }

    const placeGroup = (group: HTMLDivElement, top: number, pos: number): void => {
      group.style.top = `${Math.round(top)}px`
      group.dataset.chunkPos = String(pos)
    }

    /**
     * Hover hit-testing: show the toolbar whose measured hunk box contains the pointer.
     *
     * The toolbar itself is excluded (it sits at the hunk top and has its own `pointerenter`);
     * while the pointer is over a toolbar, the existing `visiblePos` must not be cleared by the
     * editor-level pointermove.
     */
    const onPointerMove = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest('.cm-chunkActionGroup')) return
      const editorRect = view.dom.getBoundingClientRect()
      const y = event.clientY - editorRect.top
      const hit = hoverBoxes.find((item) => y >= item.top - 2 && y <= item.top + item.height + 2)
      setVisible(hit ? hit.pos : null)
    }

    const onPointerLeave = (): void => setVisible(null)

    view.dom.addEventListener('pointermove', onPointerMove)
    view.dom.addEventListener('pointerleave', onPointerLeave)

    /**
     * Recompute and repaint.
     *
     * The layer spans the whole editor so the toolbars can sit at the content's right edge; it must
     * not be mounted inside `.cm-gutters` (position: sticky), otherwise it would be pinned while
     * the content scrolls.
     */
    const paint = (): void => {
      frame = null
      const editorRect = view.dom.getBoundingClientRect()
      hoverBoxes = measureItems(view).filter(
        (item) => item.top + item.height > 0 && item.top < editorRect.height
      )
      const items = layoutItems(hoverBoxes)
      if (items.length === 0) {
        groups = []
        visiblePos = null
        layer.replaceChildren()
        return
      }
      if (items.length !== groups.length) {
        groups = items.map((item) => createGroup(item.pos))
        visiblePos = null
        layer.replaceChildren(...groups)
      }
      for (let i = 0; i < items.length; i += 1) {
        placeGroup(groups[i], items[i].top, items[i].pos)
      }
      // Keep the current hover state coherent after a repaint (the visible hunk may be gone).
      if (visiblePos !== null && !hoverBoxes.some((item) => item.pos === visiblePos)) {
        setVisible(null)
      }
    }

    /** Batched recompute: update can fire several times per input, so do not read geometry
     * synchronously each time */
    const schedule = (): void => {
      if (frame !== null) return
      frame = requestAnimationFrame(paint)
    }

    // The geometry is only valid after the first layout pass; paint on the next frame.
    schedule()

    return {
      update(update: ViewUpdate): void {
        // Document changed (accept/reject/edit) → hunk set changed; viewport or height changed →
        // coordinates changed
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.heightChanged ||
          update.geometryChanged
        ) {
          schedule()
        }
      },
      destroy(): void {
        view.dom.removeEventListener('pointermove', onPointerMove)
        view.dom.removeEventListener('pointerleave', onPointerLeave)
        if (frame !== null) cancelAnimationFrame(frame)
        frame = null
        groups = []
        hoverBoxes = []
        visiblePos = null
        layer.remove()
      }
    }
  }

  return ViewPlugin.define(build)
}

/** For test assertions: the number of hunks in the current editor */
export function chunkCount(view: EditorView): number {
  return getChunks(view.state)?.chunks.length ?? 0
}

/**
 * For offline tooling only: exposes the "measure geometry → lay out positions" steps separately.
 *
 * Both steps are pure logic (CodeMirror geometry readings in, toolbar coordinates out), so exposing
 * them lets regression scripts verify the layout without a real layout engine: whether toolbars
 * align with each hunk's first line and dense hunks get pushed apart.
 */
export const __chunkActionGeometry = { measureItems, layoutItems, BUTTON_SIZE, MIN_GAP }

export type { Chunk }
