import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EDITOR_TOOLS } from '../../worker/editorAgent'
import { RENDER_CAPTION } from '../chat/agentLoop'
import { useStore } from '../store'
import { runAssistantTool, type AssistantContext } from './tools'
import { SCENE_TOOL_NAMES } from './sceneTools'

vi.mock('../ai/renderClient', () => ({ renderPhotoreal: vi.fn(async () => 'data:image/png;base64,RENDER') }))
vi.mock('../scene/Capture', () => ({ captureView: vi.fn((side: number) => `data:image/jpeg;base64,VIEW${side}`) }))
vi.mock('../chat/planImage', () => {
  const result = async () => ({ text: 'Found 4 walls.', overlay: 'data:image/jpeg;base64,OVERLAY', plan: PLAN, walls: PX_WALLS, size: { width: 2048, height: 600 }, metresPerPx: 0.01 })
  return { readFloorPlan: vi.fn(result), traceFloorPlan: vi.fn(result), overlayScale: () => 0.5 }
})
import { renderPhotoreal } from '../ai/renderClient'
import { captureView } from '../scene/Capture'
import { readFloorPlan, traceFloorPlan } from '../chat/planImage'

// A 4 x 3 m room, with a door and a window in its top wall.
const PLAN = [
  { id: 1, start: [-2, -1.5], end: [2, -1.5], thickness: 0.2, openings: [{ id: '1.1', position: 1, width: 0.9 }, { id: '1.2', position: 3, width: 1.2 }] },
  { id: 2, start: [-2, 1.5], end: [2, 1.5], thickness: 0.2, openings: [] },
  { id: 3, start: [-2, -1.5], end: [-2, 1.5], thickness: 0.2, openings: [] },
  { id: 4, start: [2, -1.5], end: [2, 1.5], thickness: 0.2, openings: [] },
  { id: 5, start: [0, 0], end: [1, 0], thickness: 0.2, openings: [] },
]

// Two walls down the image, 16 px thick, 500 px apart centre to centre: 484 px clear between them.
const PX_WALLS = [
  { start: { x: 100, y: 0 }, end: { x: 100, y: 400 }, thickness: 16 },
  { start: { x: 600, y: 0 }, end: { x: 600, y: 400 }, thickness: 16 },
  { start: { x: 100, y: 0 }, end: { x: 600, y: 0 }, thickness: 16 },
]

const context = (extra: Partial<AssistantContext> = {}): AssistantContext => ({
  password: 'pw',
  photos: ['data:image/jpeg;base64,SMALL'],
  plans: ['data:image/jpeg;base64,LARGE'],
  renders: 0,
  readings: new Map(),
  finishOnly: false,
  ...extra,
})

beforeEach(() => {
  useStore.setState({ walls: [], openings: [], objects: [], plan: null, roomMaterials: {}, textures: {} })
  vi.mocked(renderPhotoreal).mockClear()
})

describe('runAssistantTool', () => {
  it('has a tool in the browser for every tool the server offers the model, and no others', () => {
    const offered = EDITOR_TOOLS.map((t) => t.name).sort()
    expect(offered).toEqual([...SCENE_TOOL_NAMES, 'look', 'render_photoreal', 'read_floor_plan', 'trace_plan', 'build_plan'].sort())
  })

  it('changes the model, and reports a refusal as an error the model can act on', async () => {
    expect(await runAssistantTool('add_walls', { walls: [{ start: [0, 0], end: [4, 0] }] }, context())).toMatchObject({ content: expect.stringContaining('Added 1 wall') })
    expect(useStore.getState().walls).toHaveLength(1)
    expect(await runAssistantTool('delete_wall', { id: 'nope' }, context())).toMatchObject({ is_error: true, content: expect.stringContaining('There is no wall') })
    expect(await runAssistantTool('fly', {}, context())).toMatchObject({ is_error: true })
  })

  it('lays an attached photo on a room floor via set_room_finish', async () => {
    const ctx = context()
    const room = {
      walls: [
        { start: [0, 0], end: [4, 0] },
        { start: [4, 0], end: [4, 3] },
        { start: [4, 3], end: [0, 3] },
        { start: [0, 3], end: [0, 0] },
      ],
    }
    await runAssistantTool('add_walls', room, ctx)
    expect(await runAssistantTool('set_room_finish', { room: 1, part: 'floor', photo: 1, tile_size: 0.3 }, ctx)).toMatchObject({
      content: "Room 1's floor is now #ffffff, photo.",
    })
    const floor = Object.values(useStore.getState().roomMaterials)[0].floor
    expect(floor.textureId).toBeTruthy()
    expect(useStore.getState().textures[floor.textureId!].url).toBe(ctx.photos[0])
    expect(floor).toMatchObject({ pattern: null, tileSize: 0.3 })
    expect(await runAssistantTool('set_room_finish', { room: 1, part: 'ceiling', photo: 1 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('photo is only for a floor'),
    })
    expect(await runAssistantTool('set_room_finish', { room: 1, part: 'floor', photo: 9 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('There is no photo 9'),
    })
    expect(await runAssistantTool('set_room_finish', { part: 'floor', photo: 1 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('photo requires a room number'),
    })
    expect(await runAssistantTool('paint_walls', { photo: 1 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('photo requires a room number'),
    })
    // A model-supplied textureId is dropped; without photo (or other finish fields) the call fails.
    expect(await runAssistantTool('set_room_finish', { room: 1, part: 'floor', textureId: floor.textureId }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('Give a color'),
    })

    expect(await runAssistantTool('paint_walls', { room: 1, photo: 1, tile_size: 0.5 }, ctx)).toMatchObject({
      content: expect.stringContaining('with a photo'),
    })
    expect(useStore.getState().walls[0].material.textureId).toBe(floor.textureId)
    expect(Object.keys(useStore.getState().textures)).toHaveLength(1)
    expect(await runAssistantTool('get_scene', {}, ctx)).toMatchObject({
      content: expect.stringContaining('photo (0.5 m)'),
    })
  })

  it('refuses layout deletes and moves while matching a pinned room photo', async () => {
    const ctx = context({ finishOnly: true })
    await runAssistantTool(
      'add_walls',
      {
        walls: [
          { start: [0, 0], end: [4, 0] },
          { start: [4, 0], end: [4, 3] },
          { start: [4, 3], end: [0, 3] },
          { start: [0, 3], end: [0, 0] },
        ],
      },
      context(),
    )
    const id = useStore.getState().walls[0].id.slice(0, 6)
    expect(await runAssistantTool('delete_wall', { id }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('room photo to match finishes'),
    })
    expect(await runAssistantTool('move_wall', { id, dx: 1, dz: 0 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('room photo to match finishes'),
    })
    expect(await runAssistantTool('update_wall', { id, start: [0, 0], end: [5, 0] }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('move or resize wall refused'),
    })
    expect(await runAssistantTool('add_opening', { wall: id, type: 'door', position: 1 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('add opening refused'),
    })
    expect(await runAssistantTool('build_plan', { photo: 1 }, ctx)).toMatchObject({
      is_error: true,
      content: expect.stringContaining('build plan refused'),
    })
    // Recolour and room finishes still work.
    expect(await runAssistantTool('update_wall', { id, color: '#112233' }, ctx)).toMatchObject({
      content: expect.stringContaining('colour #112233'),
    })
    expect(await runAssistantTool('paint_walls', { room: 1, color: '#aabbcc' }, ctx)).toMatchObject({
      content: expect.stringContaining('Painted'),
    })
  })

  it('looks at the 3D view', async () => {
    expect(await runAssistantTool('look', {}, context())).toEqual({ content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'VIEW768' } }] })
    vi.mocked(captureView).mockReturnValueOnce(null)
    expect(await runAssistantTool('look', {}, context())).toEqual({ content: 'The 3D view is not ready yet.', is_error: true })
  })

  it('renders the current view through fal, at most twice for one message', async () => {
    const ctx = context()
    useStore.setState({ selectedWallId: 'some-wall' })
    const first = await runAssistantTool('render_photoreal', { style: 'oak floor' }, ctx)
    expect(captureView).toHaveBeenLastCalledWith(1024, true) // without the grid and other drafting aids
    expect(renderPhotoreal).toHaveBeenCalledWith(['data:image/jpeg;base64,VIEW1024'], 'oak floor', 'pw')
    expect(useStore.getState().selectedWallId).toBeNull() // a selection would be drawn highlighted in the picture
    expect(first.content).toEqual([{ type: 'text', text: RENDER_CAPTION }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'RENDER' } }])
    await runAssistantTool('render_photoreal', { style: 'b' }, ctx)
    expect((await runAssistantTool('render_photoreal', { style: 'c' }, ctx)).content).toContain('Already made 2')
    expect(renderPhotoreal).toHaveBeenCalledTimes(2)
    expect(await runAssistantTool('render_photoreal', { style: ' ' }, context())).toMatchObject({ is_error: true })
  })

  it('reads the larger copy of an attached plan', async () => {
    const result = await runAssistantTool('read_floor_plan', { photo: 1, overall_width_m: 10 }, context())
    expect(readFloorPlan).toHaveBeenCalledWith('data:image/jpeg;base64,LARGE', { axis: 'width', metres: 10 }, expect.any(String))
    // With the candidates in pixels of the picture, which is half the size of the image as read.
    expect((result.content as { type: string; text?: string }[]).at(-1)!.text).toContain('2: [300, 0, 300, 200]')
  })

  it('builds the walls it read from a plan, so the model does not write them out again', async () => {
    const ctx = context()
    expect(await runAssistantTool('build_plan', { photo: 1 }, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('trace_plan first') })
    await runAssistantTool('read_floor_plan', { photo: 1, overall_width_m: 4 }, ctx)
    ctx.readings.get(1)!.excluded.add(4) // the user clicked wall 4 in the picture
    const result = await runAssistantTool('build_plan', { photo: 1, windows: ['1.2'], leave_out: [5] }, ctx)
    expect(result.content).toContain('Added 3 walls')
    expect(result.content).toContain('The user chose to leave out wall 4.')
    const { walls, openings } = useStore.getState()
    expect(walls.map((w) => w.thickness)).toEqual([0.2, 0.2, 0.2])
    expect(openings.map((o) => [o.type, o.width])).toEqual([['door', 0.9], ['window', 1.2]])
    const shown = useStore.getState().plan
    expect(shown).toMatchObject({ name: 'Floor plan', widthPx: 2048, heightPx: 600, calibrated: true, url: 'data:image/jpeg;base64,LARGE' })
    expect(shown!.metresPerPx).toBe(0.01) // the reading's own scale, not one wall's length over its pixels
    expect(walls[0].start).toEqual({ x: -2, z: -1.5 })
  })

  it('gives a door read too narrow a width one can walk through', async () => {
    const ctx = context()
    await runAssistantTool('read_floor_plan', { photo: 1, overall_width_m: 4 }, ctx)
    const reading = ctx.readings.get(1)!
    reading.plan = reading.plan!.map((w) => ({ ...w, openings: w.openings.map((o) => ({ ...o, width: 0.5 })) }))
    await runAssistantTool('build_plan', { photo: 1, windows: ['1.2'] }, ctx)
    expect(useStore.getState().openings.map((o) => [o.type, o.width])).toEqual([['door', 0.7], ['window', 0.5]])
  })

  it("sets the scale from a room's labelled size between two walls of the reading before", async () => {
    const ctx = context()
    const room = { photo: 1, room_length_m: 4.84, between_walls: [1, 2] }
    expect(await runAssistantTool('read_floor_plan', room, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('without a length first') })
    vi.mocked(readFloorPlan).mockResolvedValueOnce({ text: 'Found 3 walls.', overlay: 'data:image/jpeg;base64,OVERLAY', walls: PX_WALLS, size: { width: 800, height: 600 } })
    await runAssistantTool('read_floor_plan', { photo: 1 }, ctx)
    await runAssistantTool('read_floor_plan', room, ctx)
    expect(vi.mocked(readFloorPlan).mock.lastCall![1]).toEqual({ metresPerPx: 0.01 })
    expect(await runAssistantTool('read_floor_plan', { ...room, between_walls: [1, 3] }, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('do not face each other') })
    expect(await runAssistantTool('read_floor_plan', { ...room, between_walls: [1, 9] }, ctx)).toMatchObject({ is_error: true })
  })

  it('places a traced plan, taking its scale from a room between two of the traced walls', async () => {
    const ctx = context()
    const trace = { photo: 1, walls: [[50, 0, 50, 200], [300, 0, 300, 200]], openings: [{ kind: 'window', span: [50, 40, 50, 80] }] }
    expect(await runAssistantTool('trace_plan', trace, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('exactly one real length') })
    expect(await runAssistantTool('trace_plan', { ...trace, walls: [[1, 2, 3]], overall_width_m: 9 }, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('walls[0]') })
    const result = await runAssistantTool('trace_plan', { ...trace, room_length_m: 4.84, between_walls: [1, 2] }, ctx)
    expect((result.content as { type: string }[]).map((b) => b.type)).toEqual(['text', 'image', 'text'])
    const [url, walls, openings, scaleOf] = vi.mocked(traceFloorPlan).mock.lastCall!
    expect([url, walls, openings]).toEqual(['data:image/jpeg;base64,LARGE', trace.walls, [{ kind: 'window', span: [50, 40, 50, 80] }]])
    expect(scaleOf(PX_WALLS)).toBeCloseTo(0.01) // 4.84 m over the 484 px clear between the walls as placed
    expect(() => scaleOf([PX_WALLS[0], PX_WALLS[2]])).toThrow('two parallel walls')
    expect(ctx.readings.get(1)!.plan).toBe(PLAN) // kept for the review and for build_plan
  })

  it('does not build a traced plan while something that looks unfinished has no answer', async () => {
    const ctx = context()
    const traced = await vi.mocked(traceFloorPlan)('', [], [], () => 1)
    vi.mocked(traceFloorPlan).mockResolvedValueOnce({ ...traced, flags: ['a wall ends at [497, 321] and meets no other wall'] })
    const result = await runAssistantTool('trace_plan', { photo: 1, walls: [[0, 0, 9, 0]], overall_width_m: 4 }, ctx)
    expect((result.content as { text?: string }[]).at(-1)!.text).toContain('1. a wall ends at [497, 321]')
    for (const as_drawn of [undefined, [{ point: 2, why: 'stairs' }], [{ point: 1, why: ' ' }]]) {
      expect(await runAssistantTool('build_plan', { photo: 1, as_drawn }, ctx)).toMatchObject({ is_error: true, content: expect.stringContaining('1. a wall ends at [497, 321]') })
    }
    expect(useStore.getState().walls).toEqual([])
    const as_drawn = [{ point: 1, why: 'a stub beside the kitchen opening' }]
    expect((await runAssistantTool('build_plan', { photo: 1, as_drawn }, ctx)).content).toContain('Added')
  })
})
