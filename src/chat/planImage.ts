// The browser side of reading a floor plan: the image's pixels in, and a picture of what was found out.

import { readRaster } from '../plan/readRaster'
import type { DetectedWall, Raster } from '../plan/detectWalls'
import { describePlan, inMetres, readPlan, type Calibration, type PlanReading, type PlanWall } from './floorPlan'
import { snapTrace, type Segment, type TracedOpening } from './tracePlan'

/** The picture sent back is shrunk to this many pixels on its longest side. */
const OVERLAY_SIDE = 1024

/** What reading or tracing a plan gives: `text` for the model, `overlay` a JPEG data: URL, `plan` the walls in metres once the scale is known, `walls` the same walls in pixels of the image as read, which is `size` pixels. */
export interface PlanResult {
  text: string
  overlay: string
  plan?: PlanWall[]
  walls: DetectedWall[]
  size: { width: number; height: number }
  /** Metres per pixel of the image as read, once the scale is known. */
  metresPerPx?: number
  /** For a traced plan: what looks unfinished, each in pixels of the picture. */
  flags?: string[]
}

/** How many pixels of the picture sent back there are to one pixel of an image this size as read. */
export const overlayScale = (size: { width: number; height: number }) => Math.min(1, OVERLAY_SIDE / Math.max(size.width, size.height))

const resultOf = async (url: string, raster: Raster, reading: PlanReading, text: string): Promise<PlanResult> => ({
  text,
  overlay: await picture(url, raster, reading),
  plan: reading.plan,
  walls: reading.walls,
  size: { width: raster.width, height: raster.height },
  metresPerPx: reading.metresPerPx,
})

/** Reads the plan at `url` and draws what was found on it. */
export async function readFloorPlan(url: string, calibration?: Calibration, howToBuild?: string): Promise<PlanResult> {
  const { raster } = await readRaster(url)
  const reading = readPlan(raster, calibration)
  return resultOf(url, raster, reading, describePlan(reading, howToBuild))
}

/**
 * The plan at `url` with walls and openings traced by eye, in pixels of the picture sent back before: each wall is
 * moved onto the line drawn beside it. `scaleOf` gives the metres per pixel of the image as read, from the walls once placed.
 */
export async function traceFloorPlan(url: string, walls: Segment[], openings: TracedOpening[], scaleOf: (walls: DetectedWall[]) => number, howToBuild?: string): Promise<PlanResult> {
  const { raster } = await readRaster(url)
  const k = 1 / overlayScale(raster)
  const scaled = (s: Segment) => s.map((n) => n * k) as Segment
  const trace = snapTrace(raster, walls.map(scaled), openings.map((o) => ({ ...o, span: scaled(o.span) })))
  const reading = inMetres(trace.walls, trace.openings, scaleOf(trace.walls), [], trace.kinds, raster)
  const notes = trace.notes.length ? `\nNot as traced: ${trace.notes.join('; ')}.` : ''
  const metres = reading.metresPerPx!
  const px = (s: number[]) => `[${s.map((n) => Math.round(n / k)).join(', ')}]`
  const flags = [
    // A break the width of a door or window, with none given there.
    ...trace.unopened
      .filter(([x1, y1, x2, y2]) => {
        const wide = (Math.abs(x2 - x1) + Math.abs(y2 - y1)) * metres
        return wide >= 0.5 && wide <= 2.5
      })
      .map((s) => `the plan draws a break in a wall at ${px(s)}, where you gave no opening: a door, window or pass-through?`),
    ...trace.undrawn.map((n) => `the plan draws no line under your wall ${n}, so it shows no wall there: take it out, or trace the wall you meant where it is drawn. Where rooms are open to each other, leave them open.`),
    ...trace.loose.map((p) => `a wall ends at ${px(p)} and meets no other wall, so the room beside it is not closed: should it reach a wall, perhaps one you left out?`),
  ]
  // Where a point of the picture is in the model: the plan image is centred on the origin, as in the editor.
  const n = (v: number) => Number(v.toFixed(4))
  const where = `\nA point at pixel (px, py) of the picture is at x = px * ${n(metres * k)} - ${n((raster.width / 2) * metres)}, z = py * ${n(metres * k)} - ${n((raster.height / 2) * metres)} in metres.`
  const [first, last] = [trace.walls.length - trace.added + 1, trace.walls.length]
  const added = trace.added
    ? `
${first === last ? `Wall ${first} is` : `Walls ${first} to ${last} are`} not yours. The plan draws solid black there, as it draws walls and piers, and you traced no wall over it, so ${first === last ? 'it was' : 'they were'} added. If one is not a wall, give its number in leave_out when you call build_plan.`
    : ''
  return { ...(await resultOf(url, raster, reading, describePlan(reading, howToBuild) + notes + added + where)), flags }
}

/** The plan with what was found drawn on it, and rulers along its top and left, as a JPEG data: URL. */
async function picture(url: string, raster: Raster, reading: PlanReading): Promise<string> {
  const img = new Image()
  img.src = url
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = raster.width
  canvas.height = raster.height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

  const label = (text: string, x: number, y: number, color: string) => {
    ctx.font = 'bold 22px sans-serif'
    const w = ctx.measureText(text).width + 10
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(x - w / 2, y - 14, w, 28)
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.strokeRect(x - w / 2, y - 14, w, 28)
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x, y + 1)
  }
  reading.walls.forEach(({ start, end, thickness }, i) => {
    ctx.strokeStyle = 'rgba(255, 140, 0, 0.55)'
    ctx.lineWidth = thickness
    ctx.lineCap = 'butt'
    ctx.beginPath()
    ctx.moveTo(start.x, start.y)
    ctx.lineTo(end.x, end.y)
    ctx.stroke()
    label(String(i + 1), (start.x + end.x) / 2, (start.y + end.y) / 2, '#c25e00')
  })
  reading.outlines.forEach(({ x0, y0, x1, y1 }, i) => {
    ctx.strokeStyle = '#1a9a3a'
    ctx.lineWidth = 3
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)
    label(`f${i + 1}`, (x0 + x1) / 2, (y0 + y1) / 2, '#1a9a3a')
  })
  const counted = new Map<number, number>()
  for (const gap of reading.openings) {
    const wall = reading.walls[gap.wall]
    const across = wall.start.y === wall.end.y
    const [from, to] = [gap.start, gap.end]
    const [x, y, w, h] = across
      ? [wall.start.x + from, wall.start.y - wall.thickness / 2 - 4, to - from, wall.thickness + 8]
      : [wall.start.x - wall.thickness / 2 - 4, wall.start.y + from, wall.thickness + 8, to - from]
    ctx.strokeStyle = '#1f6feb'
    ctx.lineWidth = 3
    ctx.strokeRect(x, y, w, h)
    const n = (counted.get(gap.wall) ?? 0) + 1
    counted.set(gap.wall, n)
    label(`${gap.wall + 1}.${n}`, x + w / 2, across ? y - 22 : y + h / 2, '#1f6feb')
  }

  const shrink = Math.min(1, OVERLAY_SIDE / Math.max(canvas.width, canvas.height))
  const out = document.createElement('canvas')
  out.width = Math.round(canvas.width * shrink)
  out.height = Math.round(canvas.height * shrink)
  out.getContext('2d')!.drawImage(canvas, 0, 0, out.width, out.height)
  // Rulers in the picture's own pixels, so that places on it can be named by their coordinates.
  const g = out.getContext('2d')!
  g.font = '11px sans-serif'
  g.textBaseline = 'top'
  for (const across of [true, false]) {
    for (let at = 100; at < (across ? out.width : out.height); at += 100) {
      g.fillStyle = 'rgba(200, 0, 120, 0.18)'
      if (across) g.fillRect(at, 0, 1, out.height)
      else g.fillRect(0, at, out.width, 1)
      g.fillStyle = '#c80078'
      g.textAlign = 'left'
      if (across) g.fillText(String(at), at + 2, 1)
      else g.fillText(String(at), 1, at + 2)
    }
  }
  return out.toDataURL('image/jpeg', 0.85)
}
