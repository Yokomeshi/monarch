// Running the assistant's tools in the editor: the ones that change the model (sceneTools.ts), and
// the ones that look at it, render it, or read an attached plan.

import { renderPhotoreal } from '../ai/renderClient'
import { floorPlanTool, PLAN_CAPTION, RENDER_CAPTION, type Block, type PlanReadingKept, type ToolOutcome } from '../chat/agentLoop'
import { clearDistancePx, extentOf } from '../chat/floorPlan'
import { overlayScale, traceFloorPlan } from '../chat/planImage'
import type { Segment, TracedOpening } from '../chat/tracePlan'
import type { DetectedWall } from '../plan/detectWalls'
import { detectRooms } from '../model/rooms'
import { captureView } from '../scene/Capture'
import { useStore } from '../store'
import { applySceneTool, SCENE_TOOL_NAMES } from './sceneTools'

/** What the tools need that outlives one message. */
export interface AssistantContext {
  password: string
  /** Photos the user attached, as JPEG data: URLs. Photo 1 is the first. */
  photos: string[]
  /** The same photos at a larger size, for reading floor plans. */
  plans: string[]
  /** Photoreal renders made for the message being answered. */
  renders: number
  /** The last reading of each plan, by photo number: for build_plan, and for setting the scale from a room's size. */
  readings: Map<number, PlanReadingKept>
  /**
   * True for this message when a room-pinned photo was attached: finish-matching only.
   * Layout tools that delete or move walls are refused until the next message.
   */
  finishOnly: boolean
}

/** What read_floor_plan tells the model about the walls it found with a scale. */
const HOW_TO_BUILD = 'These walls were found by line weight alone. The walls, for reference:'

/** The walls of a reading as the model can name them: in pixels of the picture it was sent, which has rulers. */
function candidates({ walls, size }: PlanReadingKept): string {
  const k = overlayScale(size)
  const px = (n: number) => Math.round(n * k)
  return [
    'These are only candidates, found by line weight: some are stairs or fixtures, and thin walls are missing. Trace the real walls yourself with trace_plan. Each candidate as [x1, y1, x2, y2] in pixels of the picture, to reuse where it is a real wall:',
    ...walls.map((w, i) => `${i + 1}: [${px(w.start.x)}, ${px(w.start.y)}, ${px(w.end.x)}, ${px(w.end.y)}]`),
  ].join('\n')
}

const segment = (v: unknown, what: string): Segment => {
  const s = Array.isArray(v) ? v.map(Number) : []
  if (s.length !== 4 || s.some((n) => !Number.isFinite(n))) throw new Error(`${what} must be [x1, y1, x2, y2] in pixels of the picture.`)
  return s as Segment
}

/** Places the walls and openings the model traced over a plan, and keeps them as the plan's reading. */
async function tracePlan(input: Record<string, unknown>, ctx: AssistantContext): Promise<Block[] | string> {
  const number = Number(input.photo)
  const url = ctx.plans[number - 1]
  if (!url) return `There is no photo ${input.photo}. ${ctx.photos.length} photo(s) have been attached.`
  const walls = (Array.isArray(input.walls) ? input.walls : []).map((w, i) => segment(w, `walls[${i}]`))
  if (walls.length === 0) throw new Error('walls is required: a list of [x1, y1, x2, y2].')
  const openings = (Array.isArray(input.openings) ? (input.openings as Record<string, unknown>[]) : []).map(
    (o, i): TracedOpening => ({ kind: o.kind === 'window' ? 'window' : 'door', span: segment(o.span, `openings[${i}].span`) }),
  )
  const [room, width, depth] = [input.room_length_m, input.overall_width_m, input.overall_depth_m].map((v) => (v === undefined ? undefined : Number(v)))
  if ([room, width, depth].filter((v) => v !== undefined).length !== 1) throw new Error('Give exactly one real length: room_length_m with between_walls, overall_width_m or overall_depth_m.')
  const metres = (room ?? width ?? depth)!
  if (!(metres > 0)) throw new Error('The length must be a positive number of metres.')
  const pair = (Array.isArray(input.between_walls) ? input.between_walls : []).map(Number)
  const scaleOf = (placed: DetectedWall[]) => {
    if (room === undefined) {
      const e = extentOf(placed)
      return metres / (width !== undefined ? e.x1 - e.x0 : e.y1 - e.y0)
    }
    const [a, b] = pair.map((n) => placed[n - 1])
    const clear = a && b ? clearDistancePx(a, b) : undefined
    if (!clear) throw new Error('between_walls must be the numbers, in your walls list (the first is 1), of two parallel walls on opposite sides of the room.')
    return metres / clear
  }
  const { text, overlay, plan, walls: placed, size, flags: unfinished = [] } = await traceFloorPlan(url, walls, openings, scaleOf, TRACED)
  const found = ctx.readings.get(number)?.candidates ?? []
  // A candidate is traced if a wall lies along most of it.
  const across = (w: DetectedWall) => w.start.y === w.end.y
  const along = (w: DetectedWall) => (across(w) ? [w.start.x, w.end.x, w.start.y] : [w.start.y, w.end.y, w.start.x])
  const k = overlayScale(size)
  const untraced = found.filter((c) => {
    const [c0, c1, cc] = along(c)
    return !placed.some((w) => {
      const [w0, w1, wc] = along(w)
      return across(w) === across(c) && Math.abs(wc - cc) <= Math.max(8, w.thickness, c.thickness) && Math.min(c1, w1) - Math.max(c0, w0) >= (c1 - c0) / 2
    })
  })
  const flags = [
    ...unfinished,
    ...untraced.map((c) => `read_floor_plan found a line at [${[c.start.x, c.start.y, c.end.x, c.end.y].map((n) => Math.round(n * k)).join(', ')}] that no wall of yours lies along: a wall you missed? Closets, kitchens and short stubs are easy to miss.`),
  ]
  ctx.readings.set(number, { plan, walls: placed, size, excluded: new Set(), candidates: found, flags, metresPerPx: placed[0] && plan?.[0] ? metresOf(placed[0], plan[0]) : undefined, image: url })
  const hint = flags.length ? `\n${OPEN_POINTS}\n${flags.map((f, i) => `${i + 1}. ${f}`).join('\n')}` : ''
  return [
    { type: 'text', text: PLAN_CAPTION },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: overlay.split(',')[1] ?? '' } },
    { type: 'text', text: text + hint },
  ]
}

/** What the model is told above the list of what looks unfinished in its trace. */
const OPEN_POINTS =
  'Open points: each is something in your trace that looks unfinished, in pixels of the picture. Look at each one on the plan. Fix the ones that are wrong in a new trace_plan call. For one the plan really draws that way, such as a line that is a stair or a counter, give its number and the reason in as_drawn when you call build_plan. build_plan does not build while a point has no answer.'

/** What trace_plan tells the model to do next. */
const TRACED =
  'These are your walls, moved onto the lines drawn on the plan, as the picture shows. Check the picture against the plan: if a wall is missing, misplaced or should not be there, call trace_plan again with the whole corrected list. When it is right, stop and let the user review it. When they say to build, call build_plan with this photo number. The walls, for reference:'

/** A door read narrower than this (m) had its gap part hidden by the leaf drawn in it. */
const MIN_DOOR = 0.7

/** add_walls takes this many walls in one call. */
const WALLS_AT_ONCE = 80

/** Metres per pixel, from a wall's length in the image and in the reading. */
function metresOf(px: DetectedWall, wall: { start: [number, number]; end: [number, number] }): number | undefined {
  const pixels = Math.hypot(px.end.x - px.start.x, px.end.y - px.start.y)
  const metres = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1])
  return pixels > 0 && metres > 0 ? metres / pixels : undefined
}

/** Put the plan image under the model, scaled, so the walls sit on the drawing. */
function showReading(reading: PlanReadingKept) {
  if (!reading.image || !reading.metresPerPx) return
  useStore.getState().showPlan({
    url: reading.image,
    name: 'Floor plan',
    widthPx: reading.size.width,
    heightPx: reading.size.height,
    metresPerPx: reading.metresPerPx,
    calibrated: true,
  })
}

/** Adds the walls last read from a plan to the model. */
function buildPlan(input: Record<string, unknown>, ctx: AssistantContext): string {
  const reading = ctx.readings.get(Number(input.photo))
  const plan = reading?.plan
  if (!plan) throw new Error(`Photo ${input.photo} has not been read with a real length yet. Call trace_plan first.`)
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  const answers = new Map((Array.isArray(input.as_drawn) ? (input.as_drawn as Record<string, unknown>[]) : []).map((a) => [Number(a?.point), String(a?.why ?? '').trim()]))
  const open = (reading!.flags ?? []).flatMap((f, i) => (answers.get(i + 1) ? [] : [`${i + 1}. ${f}`]))
  if (open.length) {
    throw new Error(`Not built: ${open.length} open point${open.length === 1 ? ' has' : 's have'} no answer. Look at each on the plan. Fix it with a new trace_plan call, or, if the plan really draws it that way, pass its number and why in as_drawn.\n${open.join('\n')}`)
  }
  const [windows, leaveOut] = [ids(input.windows), ids(input.leave_out)]
  const walls = plan
    .filter((w) => !leaveOut.includes(String(w.id)) && !reading!.excluded.has(w.id))
    .map((w) => ({
      start: w.start,
      end: w.end,
      thickness: Math.min(1, Math.max(0.03, w.thickness)),
      openings: w.openings.map((o) => {
        const kind = o.kind ?? (windows.includes(o.id) ? 'window' : 'door')
        return { kind, position: o.position, width: kind === 'door' ? Math.max(MIN_DOOR, o.width) : o.width }
      }),
    }))
  if (walls.length === 0) throw new Error('That leaves no walls to add.')
  showReading(reading!)
  const reports: string[] = []
  for (let i = 0; i < walls.length; i += WALLS_AT_ONCE) {
    reports.push(applySceneTool('add_walls', { walls: walls.slice(i, i + WALLS_AT_ONCE), ...(input.height !== undefined && { height: input.height }) }))
  }
  useStore.getState().frameModel()
  const rooms = detectRooms(useStore.getState().walls).length
  reports.push(`The model now has ${rooms} closed room${rooms === 1 ? '' : 's'}. Only a closed room gets a floor: if the plan has more rooms than that, some walls do not meet. Find them with get_scene and join them with update_wall.`)
  const byUser = [...reading!.excluded].sort((a, b) => a - b)
  if (byUser.length) reports.push(`The user chose to leave out wall${byUser.length === 1 ? '' : 's'} ${byUser.join(', ')}.`)
  return reports.join(' ')
}

/** Each render is billed, so a model that is never satisfied is stopped after this many for one message. */
const MAX_RENDERS_PER_MESSAGE = 2

const image = (dataUrl: string): Block => ({
  type: 'image',
  source: { type: 'base64', media_type: /^data:(image\/[a-z]+);/.exec(dataUrl)?.[1] ?? 'image/jpeg', data: dataUrl.split(',')[1] ?? '' },
})

/** The 3D view, or a refusal when it cannot be pictured yet. `clean` leaves out the grid and other drafting aids. */
function view(side: number, clean = false): string {
  const picture = captureView(side, clean)
  if (!picture) throw new Error('The 3D view is not ready yet.')
  return picture
}

/** Time for the editor to draw a change just made to its state. */
const nextFrames = () => new Promise<void>((resolve) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => requestAnimationFrame(() => resolve())) : resolve()))

async function renderTool(input: Record<string, unknown>, ctx: AssistantContext): Promise<Block[] | string> {
  const style = String(input.style ?? '').trim()
  if (!style) throw new Error('style is required: say what the picture should look like.')
  if (ctx.renders >= MAX_RENDERS_PER_MESSAGE) return `Already made ${MAX_RENDERS_PER_MESSAGE} photoreal renders for this message. Each one costs money. Ask the user whether they want another.`
  ctx.renders++
  // A picture of the model alone: nothing selected (a selection is drawn highlighted), and no drafting aids.
  useStore.setState({ selectedWallId: null, selectedRoomId: null, selectedOpeningId: null, selectedObjectId: null, selectedLightId: null })
  await nextFrames()
  return [{ type: 'text', text: RENDER_CAPTION }, image(await renderPhotoreal([view(1024, true)], style, ctx.password))]
}

/** Resolves photo number into a store texture id for set_room_finish (floor) or paint_walls. Drops any model-supplied textureId. */
function withPhotoTexture(name: string, input: Record<string, unknown>, ctx: AssistantContext): Record<string, unknown> {
  const { textureId: _drop, ...rest } = input
  if (rest.photo === undefined) return rest
  // Photo textures are room-scoped only: never every wall / every floor from an image alone.
  if (rest.room === undefined || rest.room === 'all') {
    throw new Error('photo requires a room number. Match one room at a time; do not apply a photo to every room.')
  }
  if (name === 'set_room_finish' && rest.part !== 'floor') {
    throw new Error('photo is only for a floor. Use set_room_finish with part "floor".')
  }
  const n = Number(rest.photo)
  if (!Number.isInteger(n) || n < 1) throw new Error('photo must be a photo number from 1.')
  const url = ctx.photos[n - 1]
  if (!url) throw new Error(`There is no photo ${rest.photo}. ${ctx.photos.length} photo(s) have been attached.`)
  return { ...rest, textureId: useStore.getState().addTextureUrl(url, `Photo ${n}`) }
}

/** Layout tools blocked while matching a pinned room photo (finishOnly). */
const LAYOUT_LOCKED = new Set(['delete_wall', 'move_wall', 'add_walls', 'add_opening', 'update_opening', 'delete_opening'])

const FINISH_ONLY_LAYOUT =
  'This message has a room photo to match finishes. Do not change the layout now — match floor, walls and ceiling only, then look. Ask in a new message to change the layout.'

function refuseLayoutIfFinishOnly(name: string, input: Record<string, unknown>, ctx: AssistantContext): string | null {
  if (!ctx.finishOnly) return null
  if (LAYOUT_LOCKED.has(name)) {
    return `${FINISH_ONLY_LAYOUT} (${name.replace(/_/g, ' ')} refused.)`
  }
  // update_wall may recolour; refuse when it moves or resizes the wall.
  if (name === 'update_wall' && (input.start !== undefined || input.end !== undefined || input.height !== undefined || input.thickness !== undefined)) {
    return `${FINISH_ONLY_LAYOUT} (move or resize wall refused.)`
  }
  return null
}

export async function runAssistantTool(name: string, input: Record<string, unknown>, ctx: AssistantContext): Promise<ToolOutcome> {
  try {
    if (SCENE_TOOL_NAMES.includes(name)) {
      const locked = refuseLayoutIfFinishOnly(name, input, ctx)
      if (locked) return { content: locked, is_error: true }
      const toolInput = name === 'set_room_finish' || name === 'paint_walls' ? withPhotoTexture(name, input, ctx) : input
      const content = applySceneTool(name, toolInput)
      // New walls may be anywhere, and any size: bring them into view.
      if (name === 'add_walls') useStore.getState().frameModel()
      return { content }
    }
    if (name === 'look') {
      // What was just changed (a wall, the camera) is drawn on the next frame: a picture taken sooner would miss it.
      await nextFrames()
      return { content: [image(view(768))] }
    }
    if (name === 'render_photoreal') return { content: await renderTool(input, ctx) }
    if (name === 'read_floor_plan') {
      const content = await floorPlanTool(input, ctx, HOW_TO_BUILD)
      // Without a scale yet, the reading's own text asks for an overall length. A room's label does as well here.
      const reading = ctx.readings.get(Number(input.photo))
      if (reading) {
        reading.candidates = reading.walls
        reading.image = ctx.plans[Number(input.photo) - 1]
        reading.metresPerPx = reading.walls[0] && reading.plan?.[0] ? metresOf(reading.walls[0], reading.plan[0]) : reading.metresPerPx
      }
      return { content: Array.isArray(content) && reading ? [...content, { type: 'text', text: candidates(reading) }] : content }
    }
    if (name === 'trace_plan') return { content: await tracePlan(input, ctx) }
    if (name === 'build_plan') {
      if (ctx.finishOnly) return { content: `${FINISH_ONLY_LAYOUT} (build plan refused.)`, is_error: true }
      return { content: buildPlan(input, ctx) }
    }
    return { content: `Unknown tool: ${name}`, is_error: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true }
  }
}
