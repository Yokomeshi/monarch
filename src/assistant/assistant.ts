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

/** The 3D view, or a refusal when it cannot be pictured yet. */
function view(side: number): string {
  const picture = captureView(side)
  if (!picture) throw new Error('The 3D view is not ready yet.')
  return picture
}

async function renderTool(input: Record<string, unknown>, ctx: AssistantContext): Promise<Block[] | string> {
  const style = String(input.style ?? '').trim()
  if (!style) throw new Error('style is required: say what the picture should look like.')
  if (ctx.renders >= MAX_RENDERS_PER_MESSAGE) return `Already made ${MAX_RENDERS_PER_MESSAGE} photoreal renders for this message. Each one costs money. Ask the user whether they want another.`
  ctx.renders++
  return [{ type: 'text', text: RENDER_CAPTION }, image(await renderPhotoreal([view(1024)], style, ctx.password))]
}

export async function runAssistantTool(name: string, input: Record<string, unknown>, ctx: AssistantContext): Promise<ToolOutcome> {
  try {
    if (SCENE_TOOL_NAMES.includes(name)) {
      const content = applySceneTool(name, input)
      // New walls may be anywhere, and any size: bring them into view.
      if (name === 'add_walls') useStore.getState().frameModel()
      return { content }
    }
    if (name === 'look') return { content: [image(view(768))] }
    if (name === 'render_photoreal') return { content: await renderTool(input, ctx) }
    if (name === 'read_floor_plan') return { content: await floorPlanTool(input, ctx) }
    return { content: `Unknown tool: ${name}`, is_error: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true }
  }
}
