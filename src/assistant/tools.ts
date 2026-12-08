// Running the assistant's tools in the editor: the ones that change the model (sceneTools.ts), and
// the ones that look at it, render it, or read an attached plan.

import { renderPhotoreal } from '../ai/renderClient'
import { floorPlanTool, RENDER_CAPTION, type Block, type ToolOutcome } from '../chat/agentLoop'
import type { PlanWall } from '../chat/floorPlan'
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
  /** The walls last read from each plan, by photo number, for build_plan. */
  readings: Map<number, PlanWall[]>
}

/** What read_floor_plan tells the model to do with the walls. Writing them all out again is slow, and a large plan does not fit in one reply. */
const HOW_TO_BUILD =
  'Do not write these walls out again. Call build_plan with this photo number: it adds every wall below, with its openings. Openings become doors unless you list their ids in windows. List wall numbers that are not walls in leave_out. The walls, for reference:'

/** add_walls takes this many walls in one call. */
const WALLS_AT_ONCE = 80

/** Adds the walls last read from a plan to the model. */
function buildPlan(input: Record<string, unknown>, ctx: AssistantContext): string {
  const plan = ctx.readings.get(Number(input.photo))
  if (!plan) throw new Error(`Photo ${input.photo} has not been read with a real length yet. Call read_floor_plan first, with overall_width_m or overall_depth_m.`)
  const ids = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  const [windows, leaveOut] = [ids(input.windows), ids(input.leave_out)]
  const walls = plan
    .filter((w) => !leaveOut.includes(String(w.id)))
    .map((w) => ({
      start: w.start,
      end: w.end,
      thickness: Math.min(1, Math.max(0.03, w.thickness)),
      openings: w.openings.map((o) => ({ kind: windows.includes(o.id) ? 'window' : 'door', position: o.position, width: o.width })),
    }))
  if (walls.length === 0) throw new Error('That leaves no walls to add.')
  const reports: string[] = []
  for (let i = 0; i < walls.length; i += WALLS_AT_ONCE) {
    reports.push(applySceneTool('add_walls', { walls: walls.slice(i, i + WALLS_AT_ONCE), ...(input.height !== undefined && { height: input.height }) }))
  }
  useStore.getState().frameModel()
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

export async function runAssistantTool(name: string, input: Record<string, unknown>, ctx: AssistantContext): Promise<ToolOutcome> {
  try {
    if (SCENE_TOOL_NAMES.includes(name)) {
      const content = applySceneTool(name, input)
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
    if (name === 'read_floor_plan') return { content: await floorPlanTool(input, ctx, HOW_TO_BUILD) }
    if (name === 'build_plan') return { content: buildPlan(input, ctx) }
    return { content: `Unknown tool: ${name}`, is_error: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true }
  }
}
