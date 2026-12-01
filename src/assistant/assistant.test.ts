import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EDITOR_TOOLS } from '../../worker/editorAgent'
import { RENDER_CAPTION } from '../chat/agentLoop'
import { useStore } from '../store'
import { runAssistantTool, type AssistantContext } from './assistant'
import { SCENE_TOOL_NAMES } from './sceneTools'

vi.mock('../ai/renderClient', () => ({ renderPhotoreal: vi.fn(async () => 'data:image/png;base64,RENDER') }))
vi.mock('../scene/Capture', () => ({ captureView: vi.fn((side: number) => `data:image/jpeg;base64,VIEW${side}`) }))
vi.mock('../chat/planImage', () => ({ readFloorPlan: vi.fn(async () => ({ text: 'Found 4 walls.', overlay: 'data:image/jpeg;base64,OVERLAY' })) }))
import { renderPhotoreal } from '../ai/renderClient'
import { captureView } from '../scene/Capture'
import { readFloorPlan } from '../chat/planImage'

const context = (): AssistantContext => ({ password: 'pw', photos: ['data:image/jpeg;base64,SMALL'], plans: ['data:image/jpeg;base64,LARGE'], renders: 0 })

beforeEach(() => {
  useStore.setState({ walls: [], openings: [], objects: [] })
  vi.mocked(renderPhotoreal).mockClear()
})

describe('runAssistantTool', () => {
  it('has a tool in the browser for every tool the server offers the model, and no others', () => {
    const offered = EDITOR_TOOLS.map((t) => t.name).sort()
    expect(offered).toEqual([...SCENE_TOOL_NAMES, 'look', 'render_photoreal', 'read_floor_plan'].sort())
  })

  it('changes the model, and reports a refusal as an error the model can act on', async () => {
    expect(await runAssistantTool('add_walls', { walls: [{ start: [0, 0], end: [4, 0] }] }, context())).toMatchObject({ content: expect.stringContaining('Added 1 wall') })
    expect(useStore.getState().walls).toHaveLength(1)
    expect(await runAssistantTool('delete_wall', { id: 'nope' }, context())).toMatchObject({ is_error: true, content: expect.stringContaining('There is no wall') })
    expect(await runAssistantTool('fly', {}, context())).toMatchObject({ is_error: true })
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
    expect(readFloorPlan).toHaveBeenCalledWith('data:image/jpeg;base64,LARGE', { axis: 'width', metres: 10 })
    expect((result.content as { type: string }[]).map((b) => b.type)).toEqual(['text', 'image', 'text'])
  })
})
