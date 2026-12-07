// Running the assistant's tools in the editor: the ones that change the model (sceneTools.ts), and
// the ones that look at it, render it, or read an attached plan.

import { renderPhotoreal } from '../ai/renderClient'
import { floorPlanTool, RENDER_CAPTION, type Block, type ToolOutcome } from '../chat/agentLoop'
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
    if (name === 'read_floor_plan') return { content: await floorPlanTool(input, ctx) }
    return { content: `Unknown tool: ${name}`, is_error: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true }
  }
}
