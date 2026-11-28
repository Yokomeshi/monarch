import { describe, expect, it } from 'vitest'
import type { DetectedWall, Raster } from '../plan/detectWalls'
import { detectOutlines } from './outlines'

type Rect = [number, number, number, number]
/** A white page with black rectangles painted on it. */
function page(width: number, height: number, ink: Rect[]): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [x0, y0, w, h] of ink) for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set([20, 20, 20, 255], (y * width + x) * 4)
  return { width, height, data }
}
/** A rectangle drawn as a thin outline, 2 px wide. */
const outline = (x: number, y: number, w: number, h: number, t = 2): Rect[] => [[x, y, w, t], [x, y + h - t, w, t], [x, y, t, h], [x + w - t, y, t, h]]

const PER_M = 100 // 100 px to the metre, so 0.01 m a pixel

describe('detectOutlines', () => {
  it('finds a rectangle drawn as a thin outline, with its outer edges', () => {
    const boxes = detectOutlines(page(600, 500, outline(140, 140, 200, 150)), [], 0.01)
    expect(boxes).toEqual([{ x0: 140, y0: 140, x1: 340, y1: 290 }])
    expect((boxes[0].x1 - boxes[0].x0) / PER_M).toBe(2)
  })

  it('finds several, in reading order', () => {
    const ink = [...outline(300, 300, 220, 90), ...outline(40, 40, 100, 100)]
    expect(detectOutlines(page(600, 500, ink), [], 0.01).map((b) => [b.x0, b.y0])).toEqual([[40, 40], [300, 300]])
  })

  it('leaves out what is not a closed box: lettering, lines, arcs, an open outline', () => {
    const letter = outline(100, 100, 18, 24) // lettering size, 0.18 x 0.24 m
    const dimensionLine: Rect[] = [[50, 400, 450, 2]]
    const open: Rect[] = [[200, 200, 100, 2], [200, 200, 2, 80], [298, 200, 2, 80]] // no bottom
    const diagonal: Rect[] = Array.from({ length: 60 }, (_, i) => [350 + i, 100 + i, 2, 2] as Rect)
    expect(detectOutlines(page(600, 500, [...letter, ...dimensionLine, ...open, ...diagonal]), [], 0.01)).toEqual([])
  })

  it('leaves out a filled shape, and a shape too big to be furniture', () => {
    expect(detectOutlines(page(600, 500, [[100, 100, 150, 100]]), [], 0.01)).toEqual([])
    expect(detectOutlines(page(900, 700, outline(20, 20, 600, 400)), [], 0.01)).toEqual([]) // 6 x 4 m: a room
  })

  it('keeps a bed and not the pillows drawn inside it', () => {
    const ink = [...outline(100, 100, 200, 160), ...outline(115, 115, 70, 40), ...outline(215, 115, 70, 40)]
    expect(detectOutlines(page(600, 500, ink), [], 0.01)).toEqual([{ x0: 100, y0: 100, x1: 300, y1: 260 }])
  })

  it('does not take a wall for furniture, even a thick closed shell of them', () => {
    // A 10 x 7 m shell of 16 px walls, as detected, with a table inside.
    const shell: Rect[] = [[100, 100, 1000, 16], [100, 784, 1000, 16], [100, 100, 16, 700], [1084, 100, 16, 700]]
    const walls: DetectedWall[] = [
      { start: { x: 100, y: 108 }, end: { x: 1100, y: 108 }, thickness: 16 },
      { start: { x: 100, y: 792 }, end: { x: 1100, y: 792 }, thickness: 16 },
      { start: { x: 108, y: 100 }, end: { x: 108, y: 800 }, thickness: 16 },
      { start: { x: 1092, y: 100 }, end: { x: 1092, y: 800 }, thickness: 16 },
    ]
    const boxes = detectOutlines(page(1200, 900, [...shell, ...outline(700, 600, 220, 90)]), walls, 0.01)
    expect(boxes).toEqual([{ x0: 700, y0: 600, x1: 920, y1: 690 }])
  })

  it('judges size by the plan\'s scale: the same 40 x 30 px drawing is furniture or lettering', () => {
    const ink = outline(100, 100, 40, 30)
    expect(detectOutlines(page(400, 300, ink), [], 0.02)).toHaveLength(1) // 0.8 x 0.6 m
    expect(detectOutlines(page(400, 300, ink), [], 0.01)).toHaveLength(1) // 0.4 x 0.3 m: the smallest that counts
    expect(detectOutlines(page(400, 300, ink), [], 0.005)).toEqual([]) // 0.2 x 0.15 m: lettering
  })
})
