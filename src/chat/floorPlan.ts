// Reading a floor plan image into walls in metres, for the read_floor_plan tool. The finding of
// walls and gaps is the editor's own (src/plan); this adds the scale and the text for the model.

import { detectPlan, type DetectedGap, type DetectedWall, type Raster } from '../plan/detectWalls'
import { detectOptions } from '../plan/suggestWalls'
import { openingGaps } from '../plan/suggestOpenings'
import { detectOutlines, type OutlineBox } from './outlines'
import { formatFeetInches } from './units'

/** The plan's scale: from the whole plan's real width (across the image) or depth (down it), outer face to outer face, or given outright. */
export type Calibration = { axis: 'width' | 'depth'; metres: number } | { metresPerPx: number }

/**
 * The clear distance in pixels between the facing sides of two parallel walls, as a room's size is labelled on a plan.
 * Undefined if the walls are not parallel or do not stand apart.
 */
export function clearDistancePx(a: DetectedWall, b: DetectedWall): number | undefined {
  const across = (w: DetectedWall) => w.start.y === w.end.y
  if (across(a) !== across(b)) return undefined
  const apart = across(a) ? Math.abs(a.start.y - b.start.y) : Math.abs(a.start.x - b.start.x)
  const clear = apart - (a.thickness + b.thickness) / 2
  return clear > 0 ? clear : undefined
}

/** A gap in a wall wide enough for a door or window. Metres along the wall from its start. */
export interface PlanOpening {
  id: string
  position: number
  width: number
  /** What it is, where the plan was traced by eye. A reading by pixels alone cannot tell. */
  kind?: 'door' | 'window'
}

/** A wall in metres. x runs right across the image, z runs down it, and (0, 0) is the middle of the plan. */
export interface PlanWall {
  id: number
  start: [number, number]
  end: [number, number]
  thickness: number
  openings: PlanOpening[]
}

/** A box drawn on the plan inside the rooms, such as a bed or a table: where its middle is and how big it is, in metres, on the same axes as the walls. */
export interface PlanFurniture {
  id: string
  center: [number, number]
  /** Across the plan (x), then down it (z). */
  size: [number, number]
}

export interface PlanReading {
  /** What was found, in image pixels, for drawing over the plan. */
  walls: DetectedWall[]
  /** The furniture outlines, in image pixels. Only found once the scale is known. */
  outlines: OutlineBox[]
  /** The gaps wide enough to be openings, by wall, in image pixels. */
  openings: DetectedGap[]
  /** The walls' outer size in pixels. */
  extentPx: { width: number; depth: number }
  /** Everything below needs the scale from a calibration. */
  metresPerPx?: number
  size?: { width: number; depth: number }
  plan?: PlanWall[]
  furniture?: PlanFurniture[]
}

/** Before the scale is known the plan is taken to be 20 m across, as the editor does. */
const PROVISIONAL_SPAN_M = 20

/** The outer edges of all the walls, in pixels. Walls here run straight across or straight down. */
export function extentOf(walls: DetectedWall[]) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const { start, end, thickness } of walls) {
    const half = thickness / 2
    const across = start.y === end.y
    x0 = Math.min(x0, Math.min(start.x, end.x) - (across ? 0 : half))
    x1 = Math.max(x1, Math.max(start.x, end.x) + (across ? 0 : half))
    y0 = Math.min(y0, Math.min(start.y, end.y) - (across ? half : 0))
    y1 = Math.max(y1, Math.max(start.y, end.y) + (across ? half : 0))
  }
  return { x0, x1, y0, y1 }
}

const mm = (metres: number) => Math.round(metres * 1000) / 1000

/** The walls in the plan, and with a calibration, in metres. */
export function readPlan(raster: Raster, calibration?: Calibration): PlanReading {
  const span = Math.max(raster.width, raster.height)
  const first = detectPlan(raster, detectOptions(PROVISIONAL_SPAN_M / span))
  if (first.walls.length === 0) return { walls: [], outlines: [], openings: [], extentPx: { width: 0, depth: 0 } }

  // What counts as a wall depends on the scale (nothing under half a metre, doors up to 2.5 m wide),
  // so once a scale is known the walls are found again with it, and it is worked out again from them.
  let found = first
  let extent = extentOf(first.walls)
  let metresPerPx: number | undefined
  if (calibration && 'metresPerPx' in calibration) {
    metresPerPx = calibration.metresPerPx
    found = detectPlan(raster, detectOptions(metresPerPx))
    if (found.walls.length > 0) extent = extentOf(found.walls)
  } else if (calibration) {
    const along = (e: typeof extent) => (calibration.axis === 'width' ? e.x1 - e.x0 : e.y1 - e.y0)
    metresPerPx = calibration.metres / along(extent)
    found = detectPlan(raster, detectOptions(metresPerPx))
    if (found.walls.length > 0) {
      extent = extentOf(found.walls)
      metresPerPx = calibration.metres / along(extent)
    }
  }
  if (metresPerPx === undefined) return { walls: found.walls, outlines: [], openings: [], extentPx: { width: extent.x1 - extent.x0, depth: extent.y1 - extent.y0 } }
  if (found.walls.length === 0) return { walls: [], outlines: [], openings: [], extentPx: { width: 0, depth: 0 } }
  return inMetres(found.walls, openingGaps(found.gaps, metresPerPx), metresPerPx, detectOutlines(raster, found.walls, metresPerPx), undefined, raster)
}

/** Walls and the openings in them, in pixels, as a reading in metres at `k` metres per pixel. `kinds` says what each opening is, if that is known. `image` is the plan's size in pixels: (0, 0) is its middle, as in the editor. */
export function inMetres(walls: DetectedWall[], openings: DetectedGap[], k: number, outlines: OutlineBox[], kinds: ('door' | 'window')[] | undefined, image: { width: number; height: number }): PlanReading {
  const extent = extentOf(walls)
  const extentPx = { width: extent.x1 - extent.x0, depth: extent.y1 - extent.y0 }
  const [cx, cy] = [image.width / 2, image.height / 2]
  const at = (p: { x: number; y: number }): [number, number] => [mm((p.x - cx) * k), mm((p.y - cy) * k)]
  return {
    walls,
    outlines,
    openings,
    extentPx,
    metresPerPx: k,
    size: { width: mm(extentPx.width * k), depth: mm(extentPx.depth * k) },
    furniture: outlines.map((b, i) => ({
      id: `f${i + 1}`,
      center: at({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }),
      size: [mm((b.x1 - b.x0) * k), mm((b.y1 - b.y0) * k)],
    })),
    plan: walls.map((w, i) => ({
      id: i + 1,
      start: at(w.start),
      end: at(w.end),
      thickness: mm(w.thickness * k),
      openings: openings.flatMap((g, n) => (g.wall === i ? [{ g, n }] : [])).map(({ g, n }, j) => ({
        id: `${i + 1}.${j + 1}`,
        position: mm(((g.start + g.end) / 2) * k),
        width: mm((g.end - g.start) * k),
        ...(kinds && { kind: kinds[n] }),
      })),
    })),
  }
}

const both = (m: number) => `${Number(m.toFixed(2))} m (${formatFeetInches(m)})`

/** How the chat page's model is told to build the walls it was given. */
const PASS_TO_WALLS = 'Pass the last line, the walls, to walls(). Decide for each opening whether it is a "door" (a leaf is drawn), a "window" (glass is drawn) or an "opening" (a plain gap) and add kind to it.'

/** What the model is told about the reading. `howToBuild` says what to do with the walls. */
export function describePlan(reading: PlanReading, howToBuild = PASS_TO_WALLS): string {
  const { walls, extentPx, plan, size, furniture = [] } = reading
  if (walls.length === 0) {
    return 'No walls were found. This reader finds solid dark straight lines on a clean plan. It misses hollow (double-line), hatched and diagonal walls. Tell the user, and ask for the room sizes to build by hand instead.'
  }
  if (!plan || !size) {
    return [
      `Found ${walls.length} walls, spanning ${Math.round(extentPx.width)} x ${Math.round(extentPx.depth)} pixels (${Math.round(extentPx.width)} across, ${Math.round(extentPx.depth)} down).`,
      'The plan has no scale yet, so there are no sizes. Look for a dimension label or scale bar on the plan. If there is none, ask the user for one real length: the whole plan\'s outer width (across) or depth (down).',
      'Then call read_floor_plan again with overall_width_m or overall_depth_m.',
    ].join('\n')
  }
  const openings = plan.reduce((n, w) => n + w.openings.length, 0)
  return [
    `Found ${walls.length} walls and ${openings} openings. Overall, outer face to outer face: ${both(size.width)} wide (x) by ${both(size.depth)} deep (z).`,
    'The picture shows each wall numbered in orange and each opening numbered in blue (wall.opening). Check it against the plan. In metres, x runs across the plan, z down it, and (0, 0) is its middle.',
    ...(furniture.length
      ? [
          `The picture also shows ${furniture.length} furniture outline${furniture.length === 1 ? '' : 's'} in green (f1, f2...): rectangles drawn inside the rooms. Each is the middle and the size (across, down) in metres. Decide what each is from its size and any label near it, give it a sensible height, stand it on the floor, and name it. Only build what is drawn.`,
          JSON.stringify(furniture),
        ]
      : []),
    howToBuild,
    JSON.stringify(plan),
  ].join('\n')
}
