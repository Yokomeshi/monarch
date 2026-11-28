// Finding furniture on a floor plan: rectangles drawn as thin outlines inside the rooms (a bed, a
// table, a sofa). Plans draw these as plain boxes, so a closed rectangle of thin ink is taken to be
// one. Walls are found elsewhere and left out here. Furniture drawn as icons, curves or hatching is not
// found, and one touching a wall is lost with it.

import type { DetectedWall, Raster } from '../plan/detectWalls'

/** The outer edges of an outline, in image pixels. x1 and y1 are the last pixel's far edge. */
export interface OutlineBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** Ink is dark in every channel over white paper, as in the wall detection. */
const INK_MAX = 127
/** Pixels around a wall that are left out, so a wall's own edge is not read as an outline. */
const WALL_MARGIN = 2
/** Smaller than this and it is lettering or a symbol, not furniture. */
const MIN_SIDE_M = 0.3
/** Longer than this and it is a room, not furniture. */
const MAX_SIDE_M = 5
/** A line is not a box: no side may be more than this many times the other. */
const MAX_ASPECT = 8
/** Each side of the outline must be drawn along at least this share of its length. */
const EDGE_COVERAGE = 0.9
/** The edges are looked for within this many pixels of the box's border, since a drawn line has width. */
const EDGE_BAND = 3
/** An outline is mostly empty: more ink than this share of its box means it is a filled shape. */
const MAX_FILL = 0.35

/** The furniture outlines on the plan: closed rectangles of thin ink, not inside another. `metresPerPx` is the plan's scale. */
export function detectOutlines(image: Raster, walls: DetectedWall[], metresPerPx: number): OutlineBox[] {
  const { width, height, data } = image
  const ink = new Uint8Array(width * height)
  for (let i = 0, p = 0; i < ink.length; i++, p += 4) {
    if ((255 - Math.max(data[p], data[p + 1], data[p + 2])) * data[p + 3] >= (255 - INK_MAX) * 255) ink[i] = 1
  }
  // Walls, with the gaps bridged in them, are not furniture.
  for (const { start, end, thickness } of walls) {
    const half = thickness / 2 + WALL_MARGIN
    const across = start.y === end.y
    const x0 = Math.max(0, Math.floor(Math.min(start.x, end.x) - (across ? WALL_MARGIN : half)))
    const x1 = Math.min(width - 1, Math.ceil(Math.max(start.x, end.x) + (across ? WALL_MARGIN : half)))
    const y0 = Math.max(0, Math.floor(Math.min(start.y, end.y) - (across ? half : WALL_MARGIN)))
    const y1 = Math.min(height - 1, Math.ceil(Math.max(start.y, end.y) + (across ? half : WALL_MARGIN)))
    for (let y = y0; y <= y1; y++) ink.fill(0, y * width + x0, y * width + x1 + 1)
  }

  const label = new Int32Array(width * height)
  const stack = new Int32Array(width * height)
  const found: OutlineBox[] = []
  let next = 1
  for (let start = 0; start < ink.length; start++) {
    if (!ink[start] || label[start]) continue
    // One connected piece of ink, by flood fill.
    const id = next++
    let top = 0
    stack[top++] = start
    label[start] = id
    let [x0, y0, x1, y1, count] = [width, height, -1, -1, 0]
    while (top > 0) {
      const at = stack[--top]
      const [x, y] = [at % width, (at / width) | 0]
      count++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy]
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue
          const n = ny * width + nx
          if (ink[n] && !label[n]) {
            label[n] = id
            stack[top++] = n
          }
        }
      }
    }

    const [w, h] = [x1 - x0 + 1, y1 - y0 + 1]
    const [short, long] = [Math.min(w, h) * metresPerPx, Math.max(w, h) * metresPerPx]
    if (short < MIN_SIDE_M || long > MAX_SIDE_M || long / short > MAX_ASPECT || count > MAX_FILL * w * h) continue
    // All four sides drawn: along each, nearly every position has ink within a few pixels of the border.
    const inked = (x: number, y: number) => label[y * width + x] === id
    const side = (length: number, at: (i: number, k: number) => boolean) => {
      let covered = 0
      for (let i = 0; i < length; i++) for (let k = 0; k < EDGE_BAND; k++) if (at(i, k)) { covered++; break }
      return covered / length >= EDGE_COVERAGE
    }
    const closed =
      side(w, (i, k) => k < h && inked(x0 + i, y0 + k)) &&
      side(w, (i, k) => k < h && inked(x0 + i, y1 - k)) &&
      side(h, (i, k) => k < w && inked(x0 + k, y0 + i)) &&
      side(h, (i, k) => k < w && inked(x1 - k, y0 + i))
    if (closed) found.push({ x0, y0, x1: x1 + 1, y1: y1 + 1 })
  }

  // A pillow drawn inside a bed is part of the bed.
  const kept = found.filter((a) => !found.some((b) => b !== a && a.x0 >= b.x0 - 1 && a.y0 >= b.y0 - 1 && a.x1 <= b.x1 + 1 && a.y1 <= b.y1 + 1))
  return kept.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
}
