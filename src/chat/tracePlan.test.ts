import { describe, expect, it } from 'vitest'
import type { Raster } from '../plan/detectWalls'
import { snapTrace } from './tracePlan'

/** A white page with black rectangles [x, y, width, height] painted on it. */
function page(width: number, height: number, ink: [number, number, number, number][]): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [x0, y0, w, h] of ink) {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) data.set([20, 20, 20, 255], (y * width + x) * 4)
  }
  return { width, height, data }
}

// A room drawn 100..500 across and 100..400 down: a 20 px shell, with a door gap in the bottom wall (x 250..330),
// a thin 4 px partition down the middle, and a bathtub drawn beside it that is not a wall.
const PLAN = page(600, 500, [
  [100, 100, 400, 20], // top
  [100, 380, 150, 20], // bottom, left of the door
  [330, 380, 170, 20], // bottom, right of the door
  [100, 100, 20, 300], // left
  [480, 100, 20, 300], // right
  [298, 120, 4, 260], // partition
  [320, 150, 60, 3], // bathtub
])

describe('snapTrace', () => {
  it('moves roughly traced walls onto the lines drawn, and joins them at the corners', () => {
    const { walls, notes } = snapTrace(PLAN, [
      [95, 104, 505, 104], // top: off to one side, and too long
      [116, 110, 116, 390], // left
      [108, 395, 490, 395], // bottom, through the door
      [306, 125, 306, 370], // partition: 6 px to the side, and short at both ends
    ])
    expect(notes).toEqual([])
    // The right wall was not traced. It is drawn solid, so it is added, and the top wall ends on it.
    expect(walls[0]).toEqual({ start: { x: 110, y: 110 }, end: { x: 490, y: 110 }, thickness: 20 })
    expect(walls[4]).toEqual({ start: { x: 490, y: 110 }, end: { x: 490, y: 390 }, thickness: 20 })
    expect(walls[1]).toEqual({ start: { x: 110, y: 110 }, end: { x: 110, y: 390 }, thickness: 20 })
    expect(walls[2]).toMatchObject({ start: { x: 110, y: 390 }, thickness: 20 })
    // The thin partition is a wall because it was traced, and ends on the walls it meets.
    expect(walls[3]).toEqual({ start: { x: 300, y: 110 }, end: { x: 300, y: 390 }, thickness: 4 })
  })

  it('places an opening on the break drawn in its wall, whatever width was traced', () => {
    const { walls, openings, kinds } = snapTrace(PLAN, [[100, 390, 500, 390]], [{ kind: 'door', span: [270, 392, 310, 392] }, { kind: 'window', span: [400, 385, 440, 385] }])
    expect(walls[0].start.x).toBe(110) // on the left wall, which is drawn solid and so was added
    expect(openings).toEqual([
      { wall: 0, start: 140, end: 220 }, // the drawn gap, 250..330
      { wall: 0, start: 290, end: 330 }, // no gap is drawn at a window: as traced
    ])
    expect(kinds).toEqual(['door', 'window'])
  })

  it('reports a break drawn in a wall where no opening was traced', () => {
    expect(snapTrace(PLAN, [[100, 390, 500, 390]]).unopened).toEqual([[250, 390, 330, 390]])
    expect(snapTrace(PLAN, [[100, 390, 500, 390]], [{ kind: 'door', span: [270, 392, 310, 392] }]).unopened).toEqual([])
  })

  it('lists the wall ends that meet no other wall', () => {
    // The shell closes. The partition is traced far short of the bottom wall: its end moves along the ink, but not that far.
    const { loose } = snapTrace(PLAN, [[100, 110, 500, 110], [110, 100, 110, 400], [100, 390, 500, 390], [490, 100, 490, 400], [300, 110, 300, 330]])
    expect(loose).toEqual([[300, 346]])
  })

  it('takes the line nearest the trace, not a longer one further off', () => {
    // A wall with a door gap (y 200..204, x 100..180 and 260..400), and an unbroken bathtub edge 8 px below it.
    const page2 = page(500, 300, [[100, 200, 80, 4], [260, 200, 140, 4], [100, 210, 300, 2]])
    expect(snapTrace(page2, [[100, 203, 400, 203]]).walls[0]).toMatchObject({ start: { x: 100, y: 202 }, thickness: 4 })
  })

  it('keeps a wall with no line near it as traced, and says so, as it does an opening off every wall', () => {
    const { walls, notes, undrawn } = snapTrace(PLAN, [[150, 250, 250, 250]], [{ kind: 'door', span: [400, 250, 440, 250] }])
    expect(walls[0]).toMatchObject({ start: { x: 150, y: 250 }, end: { x: 250, y: 250 } })
    expect(undrawn).toEqual([1])
    expect(notes).toEqual(['opening 1 is not on a traced wall, so it is left out'])
  })

  it('gives an outer wall the thickness of its piers, not of the thin window line between them', () => {
    // A wall 20 px thick down the page at x 300..320, with a long window drawn as a 4 px line along its outer face.
    const wall = page(400, 500, [[300, 50, 20, 100], [316, 150, 4, 250], [300, 400, 20, 50]])
    const { walls } = snapTrace(wall, [[318, 52, 318, 448]])
    expect(walls[0]).toMatchObject({ thickness: 20, start: { x: 310, y: 50 }, end: { x: 310, y: 450 } })
    // A partition with a short thick pier on it stays thin.
    const partition = page(400, 500, [[300, 50, 20, 30], [308, 80, 4, 370]])
    expect(snapTrace(partition, [[310, 52, 310, 448]]).walls[0].thickness).toBe(4)
  })

  it('keeps the width traced where the break drawn is much smaller, as between the frame lines of a window', () => {
    // A wall with two 12 px breaks in it, 100 px apart, under one window traced 150 px wide.
    const wall = page(500, 300, [[100, 200, 100, 6], [212, 200, 100, 6], [324, 200, 76, 6]])
    expect(snapTrace(wall, [[100, 203, 400, 203]], [{ kind: 'window', span: [190, 203, 340, 203] }]).openings).toEqual([{ wall: 0, start: 90, end: 240 }])
  })

  it('adds a wall where solid black is covered by no traced wall: a wall or a stub that was missed', () => {
    const shell: [number, number, number, number][] = [[100, 110, 500, 110], [110, 100, 110, 400], [100, 390, 500, 390], [490, 100, 490, 400]]
    expect(snapTrace(PLAN, shell).added).toBe(0) // the thin partition and the bathtub are lines, not solid
    // A stub 6 px thick standing out from the left wall, and not traced.
    const stub = page(600, 500, [[100, 100, 400, 20], [100, 380, 400, 20], [100, 100, 20, 300], [480, 100, 20, 300], [120, 250, 60, 6]])
    const found = snapTrace(stub, shell)
    expect(found.added).toBe(1)
    // It reaches the wall it stands out from, and its free end is not asked about.
    expect(found.walls[4]).toEqual({ start: { x: 110, y: 253 }, end: { x: 180, y: 253 }, thickness: 6 })
    expect(found.loose).toEqual([])
    expect(snapTrace(stub, [...shell, [118, 253, 180, 253]]).added).toBe(0)
  })
})
