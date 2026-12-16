// One user message in, a finished reply out. The model is called through the app's own /agent route
// (worker/agent.ts), which holds the key. The tools it asks for act on the viewport, which is in this
// browser, so the loop runs here: ask the model, run its tools, send back what they returned, repeat.

import { modelFromPhoto } from '../ai/falClient'
import { renderPhotoreal } from '../ai/renderClient'
import { describeCamera, parseCamera } from './camera'
import { sideBySide } from './compareImage'
import { describeMaterial, parseMaterial, unknownTarget } from './material'
import type { DetectedWall } from '../plan/detectWalls'
import { clearDistancePx, type Calibration, type PlanWall } from './floorPlan'
import { readFloorPlan } from './planImage'
import { describeLength, formatFeetInches } from './units'
import type { Measured, Viewport } from './viewport'

export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string | Block[]; is_error?: boolean }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export interface Message {
  role: 'user' | 'assistant'
  content: string | Block[]
}

/** The route refused or failed. 401 means the hosted app wants its access password. */
export class AgentError extends Error {
  constructor(
    public status: number,
    reason?: string,
  ) {
    super(`Request failed (${status})${reason ? `: ${reason}` : ''}`)
  }
}

/** A model that keeps calling tools is stopped after this many calls. */
const MAX_STEPS = 8

/**
 * The messages with every screenshot but the newest replaced by a note. Older pictures show a
 * scene that has since been replaced, and each one is sent again on every call.
 */
export function withLatestScreenshotOnly(messages: Message[]): Message[] {
  let newest = -1
  messages.forEach((m, i) => {
    if (Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result' && hasImage(b))) newest = i
  })
  return messages.map((m, i) =>
    i === newest || !Array.isArray(m.content)
      ? m
      : { ...m, content: m.content.map((b) => (b.type === 'tool_result' && hasImage(b) ? { ...b, content: '(an earlier screenshot)' } : b)) },
  )
}

const hasImage = (block: Block) => block.type === 'tool_result' && Array.isArray(block.content) && block.content.some((b) => b.type === 'image')

/** The measured objects as text for the model: each size in metres and in feet and inches. */
function describeScene(objects: Measured[]): string {
  if (objects.length === 0) return 'Nothing in the scene has a name. Set .name on each object you want measured, then render again.'
  const m = (n: number) => `${Number(n.toFixed(2))} m`
  const both = (n: number) => `${m(n)} (${formatFeetInches(n)})`
  return objects
    .map((o) => `${o.name}: ${both(o.size[0])} wide, ${both(o.size[1])} high, ${both(o.size[2])} deep. Spans x ${m(o.min[0])} to ${m(o.max[0])}, z ${m(o.min[2])} to ${m(o.max[2])}, y ${m(o.min[1])} to ${m(o.max[1])}.`)
    .join('\n')
}

/** Starts the text of a photoreal render's result, so the chat can tell it from a plain screenshot. */
export const RENDER_CAPTION = 'Photoreal render of the current scene.'
/** Starts the text of a floor plan reading's result, so the chat shows its picture to the user too. */
export const PLAN_CAPTION = 'Floor plan as read: walls numbered in orange, openings in blue, furniture in green.'
/** Starts the text of a comparison's result, so the chat shows its picture to the user too. */
export const COMPARE_CAPTION = 'Photoreal render on the left, the 3D scene now on the right.'
/** Each render is billed, so a model that is never satisfied is stopped after this many for one message. */
const MAX_RENDERS_PER_MESSAGE = 2

/** The last reading of a plan: its walls in pixels, and in metres once the scale was known. */
export interface PlanReadingKept {
  plan?: PlanWall[]
  walls: DetectedWall[]
  /** The image as read, in pixels: what the walls' positions are measured in. */
  size: { width: number; height: number }
  /** Numbers of the walls the user chose to leave out when the plan is built. */
  excluded: Set<number>
  /** The walls the pixel reader found, kept while the plan is traced by eye, to point out any not traced. */
  candidates?: DetectedWall[]
  /** For a traced plan: what looked unfinished. It is not built until the model has answered each. */
  flags?: string[]
  /** Metres per pixel of the image as read, once the scale is known. */
  metresPerPx?: number
  /** The plan image, so building can put it under the model. */
  image?: string
}

/** What the tools need beyond their own input. It outlives one message, so photos and models made from them stay known. */
export interface ToolContext {
  viewport: Viewport
  password: string
  /** Photos the user attached, as JPEG data: URLs. Photo 1 is the first. */
  photos: string[]
  /** The same photos at a larger size, for reading floor plans (1600 px, where thin lines survive). Same order as `photos`. */
  plans: string[]
  /** What each photo's model was reported as, so a photo is never sent (and billed) twice. */
  made: Map<number, string>
  /** Photoreal renders made for the message being answered. */
  renders: number
  /** The newest photoreal render, as a data: URL, for compare_look. */
  lastRender?: string
}

export const createToolContext = (viewport: Viewport, password = ''): ToolContext => ({ viewport, password, photos: [], plans: [], made: new Map(), renders: 0 })

/** Names the scene code uses to reach a model: models.<name>. */
const MODEL_NAME = /^[a-z][a-z0-9_]{0,30}$/

async function modelFromPhotoTool(input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const number = Number(input.photo)
  const name = String(input.name ?? '')
  const photo = ctx.photos[number - 1]
  if (!photo) return `There is no photo ${input.photo}. ${ctx.photos.length} photo(s) have been attached.`
  if (!MODEL_NAME.test(name)) throw new Error('name must be lowercase letters, digits and underscores, starting with a letter.')
  const earlier = ctx.made.get(number)
  if (earlier) return `Photo ${number} already has a model. ${earlier}`
  const glb = await (await modelFromPhoto(photo, ctx.password)).arrayBuffer()
  const [x, y, z] = (await ctx.viewport.addModel(name, glb)).map((n) => Number(n.toFixed(2)))
  const report = `Model "${name}" is ready: ${x} m wide (x), ${z} m deep (z), ${y} m tall (y), standing on the floor at the origin. In render_viewport code use models.${name}.clone(); scale it only if that size is wrong.`
  ctx.made.set(number, report)
  return report
}

async function renderPhotorealTool(input: Record<string, unknown>, ctx: ToolContext): Promise<Block[] | string> {
  const style = String(input.style ?? '').trim()
  if (!style) throw new Error('style is required: say what the picture should look like.')
  const number = input.photo === undefined ? undefined : Number(input.photo)
  const photo = number === undefined ? undefined : ctx.photos[number - 1]
  if (number !== undefined && !photo) return `There is no photo ${input.photo}. ${ctx.photos.length} photo(s) have been attached.`
  if (ctx.renders >= MAX_RENDERS_PER_MESSAGE) return `Already made ${MAX_RENDERS_PER_MESSAGE} photoreal renders for this message. Each one costs money. Ask the user whether they want another.`
  ctx.renders++
  // A larger picture than the usual screenshot, since fal works from it.
  const scene = await ctx.viewport.screenshot(1024)
  const result = await renderPhotoreal(photo ? [scene, photo] : [scene], style, ctx.password)
  ctx.lastRender = result
  const media = /^data:(image\/[a-z]+);/.exec(result)?.[1] ?? 'image/jpeg'
  return [
    { type: 'text', text: RENDER_CAPTION },
    { type: 'image', source: { type: 'base64', media_type: media, data: result.split(',')[1] ?? '' } },
  ]
}

/**
 * Reads the attached photo the input names as a floor plan: what was found as text, with a picture of it.
 * The walls read are kept in `ctx.readings`, if it is there, under the photo's number. `howToBuild` replaces what the model is told to do with them.
 * With readings kept, the scale can also come from a room's labelled size: room_length_m between two walls of the reading before.
 */
export async function floorPlanTool(input: Record<string, unknown>, ctx: Pick<ToolContext, 'photos' | 'plans'> & { readings?: Map<number, PlanReadingKept> }, howToBuild?: string): Promise<Block[] | string> {
  const number = Number(input.photo)
  const url = ctx.plans[number - 1]
  if (!url) return `There is no photo ${input.photo}. ${ctx.photos.length} photo(s) have been attached.`
  const [width, depth] = [input.overall_width_m, input.overall_depth_m].map((v) => (v === undefined ? undefined : Number(v)))
  if (width !== undefined && depth !== undefined) throw new Error('Give overall_width_m or overall_depth_m, not both.')
  const metres = width ?? depth
  if (metres !== undefined && !(metres > 0)) throw new Error('The overall length must be a positive number of metres.')
  let calibration: Calibration | undefined = metres === undefined ? undefined : { axis: width !== undefined ? 'width' : 'depth', metres }
  if (input.room_length_m !== undefined) {
    if (metres !== undefined) throw new Error('Give an overall length or room_length_m, not both.')
    const room = Number(input.room_length_m)
    if (!(room > 0)) throw new Error('room_length_m must be a positive number of metres.')
    const before = ctx.readings?.get(number)
    if (!before) throw new Error('Read the plan once without a length first, so the walls have numbers.')
    const [a, b] = (Array.isArray(input.between_walls) ? input.between_walls : []).map((n) => before.walls[Number(n) - 1])
    if (!a || !b) throw new Error('between_walls must be two wall numbers from the picture of the last reading, such as [3, 7].')
    const clear = clearDistancePx(a, b)
    if (!clear) throw new Error('Those two walls do not face each other. Pick two parallel walls on opposite sides of the room.')
    calibration = { metresPerPx: room / clear }
  }
  const { text, overlay, plan, walls, size, metresPerPx } = await readFloorPlan(url, calibration, howToBuild)
  ctx.readings?.set(number, { plan, walls, size, excluded: new Set(), metresPerPx })
  return [
    { type: 'text', text: PLAN_CAPTION },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: overlay.split(',')[1] ?? '' } },
    { type: 'text', text },
  ]
}

async function compareLookTool(ctx: ToolContext): Promise<Block[] | string> {
  if (!ctx.lastRender) return 'There is no photoreal render yet. Call render_photoreal first.'
  const picture = await sideBySide(ctx.lastRender, await ctx.viewport.screenshot(768))
  return [
    { type: 'text', text: COMPARE_CAPTION },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: picture.split(',')[1] ?? '' } },
    {
      type: 'text',
      text: 'Left: the photoreal render. Right: the 3D scene as it is now, from the camera as it is now (if the camera has moved since the render, the two will not line up). Use set_material to bring the right side closer to the left: colours, shine, the floor. Change only looks. Sizes and positions stay as measured, because the render drifts and the 3D scene is the truth.',
    },
  ]
}

async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  try {
    if (name === 'render_viewport') {
      const result = await ctx.viewport.render(String(input.code ?? ''))
      return result === 'ok' ? { content: 'ok' } : { content: result, is_error: true }
    }
    if (name === 'screenshot_viewport') {
      const dataUrl = await ctx.viewport.screenshot()
      return { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: dataUrl.split(',')[1] ?? '' } }] }
    }
    if (name === 'convert_length') {
      const lengths = Array.isArray(input.lengths) ? input.lengths : []
      return { content: lengths.map((l) => describeLength(String(l))).join('\n') || 'No lengths were given.' }
    }
    if (name === 'read_floor_plan') return { content: await floorPlanTool(input, ctx) }
    if (name === 'render_photoreal') return { content: await renderPhotorealTool(input, ctx) }
    if (name === 'compare_look') return { content: await compareLookTool(ctx) }
    if (name === 'set_material') {
      const request = parseMaterial(input)
      if (typeof request === 'string') throw new Error(request)
      const result = await ctx.viewport.setMaterial(request)
      if (result.changed === 0) throw new Error(unknownTarget(request.target, result.targets))
      return { content: describeMaterial(request, result) }
    }
    if (name === 'set_camera') {
      const request = parseCamera(input)
      if (typeof request === 'string') throw new Error(request)
      return { content: describeCamera(request, await ctx.viewport.setCamera(request)) }
    }
    if (name === 'measure_scene') return { content: describeScene(await ctx.viewport.measure()) }
    if (name === 'model_from_photo') return { content: await modelFromPhotoTool(input, ctx) }
    return { content: `Unknown tool: ${name}`, is_error: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), is_error: true }
  }
}

export interface TurnResult {
  /** The whole conversation so far, including this turn. */
  messages: Message[]
  /** The model was still calling tools when MAX_STEPS ran out. */
  stoppedEarly: boolean
  /** Why the model's last reply ended, in the API's word: end_turn, max_tokens and so on. */
  stopReason?: string
}

/** What a tool gives back to the model. */
export type ToolOutcome = Pick<Block & { type: 'tool_result' }, 'content' | 'is_error'>

export interface Conversation {
  password: string
  /** Which of the server's fixed set-ups to use: the chat page's (the default) or the editor's. */
  app?: 'editor'
  runTool: (name: string, input: Record<string, unknown>) => Promise<ToolOutcome>
  /** A model that keeps calling tools is stopped after this many rounds. */
  maxSteps?: number
}

/**
 * Adds the user's message (text, or text and photos) to the conversation and runs it until the model answers without asking for a tool.
 * `onProgress` is given the conversation after each step. Throws AgentError if the route fails,
 * leaving the caller's own copy of the conversation as it was.
 */
export async function converse(
  history: Message[],
  content: string | Block[],
  { password, app, runTool: run, maxSteps = MAX_STEPS }: Conversation,
  onProgress: (messages: Message[]) => void = () => {},
): Promise<TurnResult> {
  let messages: Message[] = [...history, { role: 'user', content }]
  onProgress(messages)
  for (let step = 0; step < maxSteps; step++) {
    const response = await fetch('agent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(password && { 'X-App-Password': password }) },
      // The editor's model keeps its reasoning only while earlier messages are sent back unchanged, so its
      // history goes whole. The chat page's is trimmed of old screenshots, as it always was.
      body: JSON.stringify({ ...(app && { app }), messages: app ? messages : withLatestScreenshotOnly(messages) }),
    })
    const body = await response.json().catch(() => undefined) // not JSON, as from a static host's 404 page
    if (!response.ok) {
      const reason = body?.error ?? body?.error?.message
      throw new AgentError(response.status, typeof reason === 'string' ? reason.replace(/\.$/, '') : undefined)
    }
    const reply: Block[] = body.content ?? []
    messages = [...messages, { role: 'assistant', content: reply }]
    onProgress(messages)
    const calls = reply.filter((b): b is Block & { type: 'tool_use' } => b.type === 'tool_use')
    if (body.stop_reason !== 'tool_use' || calls.length === 0) return { messages, stoppedEarly: false, stopReason: body.stop_reason }

    const results: Block[] = []
    for (const call of calls) results.push({ type: 'tool_result', tool_use_id: call.id, ...(await run(call.name, call.input)) })
    messages = [...messages, { role: 'user', content: results }]
    onProgress(messages)
  }
  return { messages, stoppedEarly: true }
}

/** The chat page's conversation: its tools act on the viewport in `ctx`. */
export function sendMessage(
  history: Message[],
  content: string | Block[],
  ctx: ToolContext,
  onProgress: (messages: Message[]) => void = () => {},
): Promise<TurnResult> {
  ctx.renders = 0
  return converse(history, content, { password: ctx.password, runTool: (name, input) => runTool(name, input, ctx) }, onProgress)
}
