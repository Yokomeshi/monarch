// Walls traced on a floor plan by eye, made exact. The model looks at the plan and says roughly where
// each wall runs. It can tell a wall from a bathtub, which the pixel reader (src/plan) cannot, but its
// coordinates are a little off. So each traced wall is moved onto the line of ink drawn beside it.

import { inkMask, type DetectedGap, type DetectedWall, type Raster } from '../plan/detectWalls'

/** A wall or an opening as traced: [x1, y1, x2, y2] in pixels of the image. */
export type Segment = [number, number, number, number]

export interface TracedOpening {
  kind: 'door' | 'window'
  /** From one side of the opening to the other, along its wall. */
  span: Segment
}

export interface Trace {
  walls: DetectedWall[]
  /** The openings placed on those walls, and what each is, in the same order. */
  openings: DetectedGap[]
  kinds: ('door' | 'window')[]
  /** What could not be done as asked, for the model. */
  notes: string[]
  /** Breaks drawn in the walls where no opening was traced: each may be a door that was missed. */
  unopened: Segment[]
  /** Numbers of the walls (the first is 1) with no line drawn under them: they are kept as traced. */
  undrawn: number[]
  /** How many walls at the end of `walls` were not traced: the plan draws solid black there, as it draws walls and piers. */
  added: number
  /** Wall ends, [x, y], that meet no other wall: a room with one of these in its outline is not closed. */
  loose: [number, number][]
}

/** A traced wall may be this far (px) to the side of the drawn line. */
const SIDE_REACH = 12
/** A traced end may be this far (px) from where the drawn line ends. */
const END_REACH = 16
/** Less ink than this share of a traced wall's length and no line was drawn there. */
const MIN_COVERAGE = 0.35
/** A row this much as inked as the most inked one in reach is taken if it is nearer. */
const NEAR_ENOUGH = 0.7
/** Rows beside the best one belong to the same stroke while they are this much as inked. */
const SAME_STROKE = 0.6
/** The thickness given to a wall with no drawn line to measure. */
const UNDRAWN_THICKNESS = 6
/** Ink that runs further than this (px) across a wall is another wall crossing it. */
const CROSSING = 40
/** A wall drawn thicker along this share of its length is that thick. */
const THICK_SHARE = 0.2
/** An opening may be traced this far (px) from its wall. */
const OPENING_REACH = 30
/** A drawn break is the opening traced over it if it is at least this share of the traced width. */
const SAME_OPENING = 0.6
/** Ink this many pixels thick both ways is solid black: a wall or a pier, not a line. */
const SOLID = 5
/** Solid black this close (px) to a traced wall belongs to it. */
const COVER = 8
/** A patch of solid black smaller than this many pixels is not a wall. */
const MIN_PATCH = 40
/** At most this many patches become walls, largest first. */
const MAX_PATCHES = 12
/** A break in a wall's ink at least this long (px) may be the opening traced over it. */
const MIN_BREAK = 6

/** A wall in one orientation: `a` runs along it, `c` across it. Ends are pixel edges. */
interface Band {
  across: boolean
  a0: number
  a1: number
  c0: number
  c1: number
  /** The breaks in its ink, [from, to) along it. */
  breaks: [number, number][]
}

const centre = (b: Band) => (b.c0 + b.c1) / 2

/**
 * The traced walls moved onto the ink, and the traced openings placed on them. Walls run straight across
 * or straight down the image: a slanted one is straightened along its longer direction.
 */
export function snapTrace(image: Raster, walls: Segment[], openings: TracedOpening[] = []): Trace {
  const { width, height } = image
  const ink = inkMask(image)
  const notes: string[] = []
  const undrawn: number[] = []

  const bands = walls.map(([x1, y1, x2, y2], i): Band => {
    const across = Math.abs(x2 - x1) >= Math.abs(y2 - y1)
    const [limitA, limitC] = across ? [width, height] : [height, width]
    const at = (a: number, c: number) => a >= 0 && c >= 0 && a < limitA && c < limitC && ink[across ? c * width + a : a * width + c] === 1
    let [a0, a1] = (across ? [x1, x2] : [y1, y2]).map(Math.round).sort((p, q) => p - q)
    const c = Math.round(across ? (y1 + y2) / 2 : (x1 + x2) / 2)
    const coverage = (row: number) => {
      let n = 0
      for (let a = a0; a < a1; a++) if (at(a, row)) n++
      return n / Math.max(1, a1 - a0)
    }
    // The nearest row that is about as inked as any in reach: a longer line a little further off, such as
    // the edge of a bathtub beside a wall with a door in it, does not pull the wall away.
    const rows = [c, ...Array.from({ length: SIDE_REACH }, (_, d) => [c - d - 1, c + d + 1]).flat()]
    const most = Math.max(...rows.map(coverage))
    const best = rows.find((row) => coverage(row) >= NEAR_ENOUGH * most)!
    if (most < MIN_COVERAGE) {
      undrawn.push(i + 1)
      return { across, a0, a1, c0: c - UNDRAWN_THICKNESS / 2, c1: c + UNDRAWN_THICKNESS / 2, breaks: [] }
    }
    let [c0, c1] = [best, best + 1]
    while (best - c0 < 40 && coverage(c0 - 1) >= SAME_STROKE * most) c0--
    while (c1 - best < 40 && coverage(c1) >= SAME_STROKE * most) c1++
    const mid = Math.floor((c0 + c1) / 2)
    const inked = (a: number) => at(a, mid)
    // Each end goes out to where the ink stops, or in to where it starts.
    const settle = (end: number, out: -1 | 1) => {
      const edge = (a: number) => (out === 1 ? a - 1 : a) // the pixel just inside an end
      let a = end
      if (inked(edge(a))) while (Math.abs(a - end) < END_REACH && inked(edge(a + out))) a += out
      else {
        while (Math.abs(a - end) < END_REACH && !inked(edge(a))) a -= out
        if (!inked(edge(a))) a = end
      }
      return a
    }
    a0 = settle(a0, -1)
    a1 = settle(a1, 1)
    const breaks: [number, number][] = []
    for (let a = a0; a < a1; a++) {
      if (inked(a)) continue
      const from = a
      while (a < a1 && !inked(a)) a++
      if (a - from >= MIN_BREAK) breaks.push([from, a])
    }
    // An outer wall is often drawn thick only between its windows, which are thin lines. Where a good part
    // of the wall is drawn thicker than the line it was placed on, it is that thick.
    const strokes: [number, number][] = []
    for (let a = a0; a < a1; a++) {
      // The widest ink across the wall here that touches its line.
      let widest: [number, number] | undefined
      for (let c = c0; c < c1; c++) {
        if (!at(a, c)) continue
        let [lo, hi] = [c, c + 1]
        while (c - lo <= CROSSING && at(a, lo - 1)) lo--
        while (hi - c <= CROSSING && at(a, hi)) hi++
        if (hi - lo <= CROSSING && (!widest || hi - lo > widest[1] - widest[0])) widest = [lo, hi]
        c = hi
      }
      if (widest) strokes.push(widest)
    }
    strokes.sort((p, q) => p[1] - p[0] - (q[1] - q[0]))
    const thick = strokes[strokes.length - Math.ceil((a1 - a0) * THICK_SHARE)]
    if (thick && thick[1] - thick[0] > c1 - c0) [c0, c1] = thick
    return { across, a0, a1, c0, c1, breaks }
  })

  // Walls and piers are drawn solid, and fixtures as outlines. So solid black that no traced wall covers is
  // a wall that was missed, often a short stub, and is added.
  const traced = bands.length
  bands.push(...solidStubs(ink, width, height, bands))

  // An end that reaches a wall running the other way moves onto that wall's centre-line, so corners share a point.
  const snapped = bands.map((b) => {
    const snap = (a: number) => {
      const hit = bands.find((o) => {
        const reach = Math.max(END_REACH, o.c1 - o.c0)
        return o.across !== b.across && Math.abs(a - centre(o)) <= reach && centre(b) >= o.a0 - reach && centre(b) <= o.a1 + reach
      })
      return hit ? centre(hit) : a
    }
    return { ...b, a0: snap(b.a0), a1: snap(b.a1) }
  })

  const placed: DetectedGap[] = []
  const kinds: ('door' | 'window')[] = []
  openings.forEach(({ kind, span: [x1, y1, x2, y2] }, i) => {
    const [mx, my] = [(x1 + x2) / 2, (y1 + y2) / 2]
    let wall = -1
    let nearest = OPENING_REACH
    snapped.slice(0, traced).forEach((b, j) => {
      const [a, c] = b.across ? [mx, my] : [my, mx]
      const off = Math.abs(c - centre(b))
      if (a >= b.a0 && a <= b.a1 && off < nearest) [wall, nearest] = [j, off]
    })
    if (wall < 0) return void notes.push(`opening ${i + 1} is not on a traced wall, so it is left out`)
    const b = snapped[wall]
    let [from, to] = (b.across ? [x1, x2] : [y1, y2]).sort((p, q) => p - q)
    // A break drawn in the wall there is the opening itself, and exact. A break much smaller than what was
    // traced is not: it is the space between a window's frame lines, or what a door's leaf leaves of its gap.
    const drawn = b.breaks.find(([p, q]) => Math.min(q, to) - Math.max(p, from) > 0 && q - p >= SAME_OPENING * (to - from))
    if (drawn) [from, to] = drawn
    from = Math.max(from, b.a0)
    to = Math.min(to, b.a1)
    if (to - from < MIN_BREAK) return void notes.push(`opening ${i + 1} has no width, so it is left out`)
    placed.push({ wall, start: from - b.a0, end: to - b.a0 })
    kinds.push(kind)
  })

  // Breaks are along the wall as first placed; openings are measured from its start after the corners were joined.
  const unopened = snapped.flatMap((b, j) =>
    b.breaks
      .filter(([p, q]) => !placed.some((g) => g.wall === j && Math.min(q, g.end + b.a0) - Math.max(p, g.start + b.a0) > 0))
      .map(([p, q]): Segment => (b.across ? [p, centre(b), q, centre(b)] : [centre(b), p, centre(b), q])),
  )

  // An end meets a wall running the other way if it lies on that wall's centre-line, within its length.
  // A stub that was added is not asked about: it stands free where the plan draws it.
  const loose = snapped.slice(0, traced).flatMap((b) =>
    [b.a0, b.a1]
      .filter((a) => !snapped.some((o) => o.across !== b.across && Math.abs(a - centre(o)) < 0.5 && centre(b) >= o.a0 - 0.5 && centre(b) <= o.a1 + 0.5))
      .map((a): [number, number] => (b.across ? [a, centre(b)] : [centre(b), a])),
  )

  return {
    loose,
    unopened,
    undrawn,
    added: snapped.length - traced,
    walls: snapped.map((b) => {
      const [start, end] = [b.a0, b.a1].map((a) => (b.across ? { x: a, y: centre(b) } : { x: centre(b), y: a }))
      return { start, end, thickness: b.c1 - b.c0 }
    }),
    openings: placed,
    kinds,
    notes,
  }
}

/** A wall for each straight bar of solid black that lies on none of the walls, largest first. */
function solidStubs(ink: Uint8Array, width: number, height: number, walls: Band[]): Band[] {
  // How far the ink runs through each pixel, across and down. Solid: at least SOLID both ways.
  const [runAcross, runDown] = [new Uint16Array(width * height), new Uint16Array(width * height)]
  const runs = (into: Uint16Array, count: number, length: number, at: (line: number, i: number) => number) => {
    for (let line = 0; line < count; line++) {
      for (let i = 0; i < length; i++) {
        if (!ink[at(line, i)]) continue
        const from = i
        while (i < length && ink[at(line, i)]) i++
        for (let j = from; j < i; j++) into[at(line, j)] = i - from
      }
    }
  }
  runs(runAcross, height, width, (y, x) => y * width + x)
  runs(runDown, width, height, (x, y) => y * width + x)
  // 1 for solid black that runs across, 2 for down: an L of two walls is then two bars, not one block.
  const solid = new Uint8Array(width * height)
  for (let i = 0; i < solid.length; i++) if (runAcross[i] >= SOLID && runDown[i] >= SOLID) solid[i] = runAcross[i] >= runDown[i] ? 1 : 2
  for (const b of walls) {
    const [x0, x1, y0, y1] = b.across ? [b.a0, b.a1, b.c0, b.c1] : [b.c0, b.c1, b.a0, b.a1]
    for (let y = Math.max(0, Math.floor(y0 - COVER)); y < Math.min(height, y1 + COVER); y++) {
      for (let x = Math.max(0, Math.floor(x0 - COVER)); x < Math.min(width, x1 + COVER); x++) solid[y * width + x] = 0
    }
  }
  const patches: { box: Segment; size: number; across: boolean }[] = []
  for (let start = 0; start < solid.length; start++) {
    const kind = solid[start]
    if (!kind) continue
    const box: Segment = [width, height, 0, 0]
    const todo = [start]
    solid[start] = 0
    let size = 0
    while (todo.length) {
      const at = todo.pop()!
      const [x, y] = [at % width, Math.floor(at / width)]
      size++
      box[0] = Math.min(box[0], x)
      box[1] = Math.min(box[1], y)
      box[2] = Math.max(box[2], x + 1)
      box[3] = Math.max(box[3], y + 1)
      for (const next of [x > 0 && at - 1, x < width - 1 && at + 1, y > 0 && at - width, y < height - 1 && at + width]) {
        if (next !== false && solid[next] === kind) {
          solid[next] = 0
          todo.push(next)
        }
      }
    }
    if (size >= MIN_PATCH) patches.push({ box, size, across: kind === 1 })
  }
  const within = (b: Band, a: number, c: number) => a >= b.a0 && a < b.a1 && c >= b.c0 && c < b.c1
  return patches
    .sort((p, q) => q.size - p.size)
    .slice(0, MAX_PATCHES)
    .map(({ box: [x0, y0, x1, y1], across }) => {
      const b: Band = across ? { across, a0: x0, a1: x1, c0: y0, c1: y1, breaks: [] } : { across, a0: y0, a1: y1, c0: x0, c1: x1, breaks: [] }
      // Each end goes on along its ink, which may be drawn thinner there, as far as a traced wall.
      const mid = Math.floor(centre(b))
      const free = (a: number) => {
        const [x, y] = across ? [a, mid] : [mid, a]
        return x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1 && !walls.some((w) => (w.across ? within(w, x, y) : within(w, y, x)))
      }
      const [from, to] = [b.a0, b.a1]
      while (from - b.a0 < CROSSING && free(b.a0 - 1)) b.a0--
      while (b.a1 - to < CROSSING && free(b.a1)) b.a1++
      return b
    })
}
