import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentError, COMPARE_CAPTION, createToolContext, PLAN_CAPTION, RENDER_CAPTION, sendMessage, withLatestScreenshotOnly, type Block, type Message } from './agentLoop'
import type { Viewport } from './viewport'

const reply = (content: Block[], stop_reason: string) => new Response(JSON.stringify({ content, stop_reason }))
const toolUse = (id: string, name: string, input = {}): Block => ({ type: 'tool_use', id, name, input })
const viewport = (over: Partial<Viewport> = {}): Viewport => ({
  render: vi.fn(async () => 'ok'),
  screenshot: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
  measure: vi.fn(async () => []),
  setCamera: vi.fn(async () => ({ inside: true })),
  setMaterial: vi.fn(async () => ({ changed: 1, targets: ['floor', 'walls', 'sofa'] })),
  addModel: vi.fn(async () => [0.6, 0.85, 0.5] as [number, number, number]),
  ...over,
})

vi.mock('./compareImage', () => ({ sideBySide: vi.fn(async () => 'data:image/jpeg;base64,SIDEBYSIDE') }))
import { sideBySide } from './compareImage'
vi.mock('./planImage', () => ({ readFloorPlan: vi.fn(async () => ({ text: 'Found 4 walls.', overlay: 'data:image/jpeg;base64,OVERLAY' })) }))
import { readFloorPlan } from './planImage'
vi.mock('../ai/renderClient', () => ({ renderPhotoreal: vi.fn(async () => 'data:image/jpeg;base64,RENDER') }))
vi.mock('../ai/falClient', () => ({ modelFromPhoto: vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])])) }))
import { modelFromPhoto } from '../ai/falClient'
import { renderPhotoreal } from '../ai/renderClient'

afterEach(() => vi.unstubAllGlobals())

describe('sendMessage', () => {
  it('runs the tools the model asks for and sends their results back until it answers', async () => {
    const calls = [
      reply([toolUse('a', 'render_viewport', { code: 'scene.add(new THREE.Mesh())' })], 'tool_use'),
      reply([toolUse('b', 'screenshot_viewport')], 'tool_use'),
      reply([{ type: 'text', text: 'Here is your room.' }], 'end_turn'),
    ]
    const upstream = vi.fn(async () => calls.shift()!)
    vi.stubGlobal('fetch', upstream)
    const v = viewport()
    const { messages, stoppedEarly } = await sendMessage([], 'a 4 x 5 m room', createToolContext(v, ''))
    expect(stoppedEarly).toBe(false)
    expect(v.render).toHaveBeenCalledWith('scene.add(new THREE.Mesh())')
    expect(v.screenshot).toHaveBeenCalledTimes(1)
    expect(upstream).toHaveBeenCalledTimes(3)
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    const shot = (messages[4].content as Block[])[0]
    expect(shot).toMatchObject({ type: 'tool_result', tool_use_id: 'b', content: [{ type: 'image', source: { data: 'AAAA' } }] })
  })

  it('returns a failing render to the model as an error it can fix', async () => {
    const calls = [reply([toolUse('a', 'render_viewport', { code: 'oops(' })], 'tool_use'), reply([{ type: 'text', text: 'fixed' }], 'end_turn')]
    vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    const { messages } = await sendMessage([], 'x', createToolContext(viewport({ render: async () => 'Error: SyntaxError' }), ''))
    expect((messages[2].content as Block[])[0]).toMatchObject({ tool_use_id: 'a', content: 'Error: SyntaxError', is_error: true })
  })

  it('reports a viewport that does not answer, and a tool it does not know, to the model', async () => {
    const calls = [reply([toolUse('a', 'screenshot_viewport'), toolUse('b', 'launch_missiles')], 'tool_use'), reply([], 'end_turn')]
    vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    const { messages } = await sendMessage([], 'x', createToolContext(viewport({ screenshot: async () => { throw new Error('no answer') } }), ''))
    expect(messages[2].content).toMatchObject([
      { tool_use_id: 'a', content: 'no answer', is_error: true },
      { tool_use_id: 'b', is_error: true },
    ])
  })

  it('converts lengths exactly for the model, and says which it could not read', async () => {
    const calls = [reply([toolUse('a', 'convert_length', { lengths: ['195 cm', 'big'] })], 'tool_use'), reply([], 'end_turn')]
    vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    const { messages } = await sendMessage([], 'x', createToolContext(viewport(), ''))
    expect((messages[2].content as Block[])[0]).toMatchObject({
      tool_use_id: 'a',
      content: '195 cm = 1.95 m = 6 ft 4.8 in\nbig = could not read this as a length',
    })
  })

  describe('model_from_photo', () => {
    const ask = (...inputs: Record<string, unknown>[]) => {
      const calls = [...inputs.map((input, i) => reply([toolUse(`t${i}`, 'model_from_photo', input)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }

    it('sends the photo to fal, gives the model to the viewport, and tells the model its size', async () => {
      vi.mocked(modelFromPhoto).mockClear()
      ask({ photo: 1, name: 'sofa' })
      const v = viewport()
      const ctx = createToolContext(v, 'pw')
      ctx.photos.push('data:image/jpeg;base64,PHOTO')
      const { messages } = await sendMessage([], 'x', ctx)
      expect(modelFromPhoto).toHaveBeenCalledWith('data:image/jpeg;base64,PHOTO', 'pw')
      expect(v.addModel).toHaveBeenCalledWith('sofa', expect.any(ArrayBuffer))
      expect(resultOf(messages, 2).content).toContain('0.6 m wide (x), 0.5 m deep (z), 0.85 m tall (y)')
      expect(resultOf(messages, 2).content).toContain('models.sofa.clone()')
    })

    it('never sends the same photo to fal twice, since every run is billed', async () => {
      vi.mocked(modelFromPhoto).mockClear()
      ask({ photo: 1, name: 'sofa' }, { photo: 1, name: 'couch' })
      const ctx = createToolContext(viewport())
      ctx.photos.push('data:image/jpeg;base64,PHOTO')
      const { messages } = await sendMessage([], 'x', ctx)
      expect(modelFromPhoto).toHaveBeenCalledTimes(1)
      expect(resultOf(messages, 4).content).toContain('already has a model')
    })

    it('refuses a photo that was never attached, or a name scene code cannot use, without calling fal', async () => {
      vi.mocked(modelFromPhoto).mockClear()
      ask({ photo: 2, name: 'sofa' }, { photo: 1, name: 'Big Sofa' })
      const ctx = createToolContext(viewport())
      ctx.photos.push('data:image/jpeg;base64,PHOTO')
      const { messages } = await sendMessage([], 'x', ctx)
      expect(resultOf(messages, 2)).toMatchObject({ content: expect.stringContaining('There is no photo 2') })
      expect(resultOf(messages, 4)).toMatchObject({ is_error: true, content: expect.stringContaining('lowercase') })
      expect(modelFromPhoto).not.toHaveBeenCalled()
    })

    it('tells the model when fal fails, and lets it try again', async () => {
      vi.mocked(modelFromPhoto).mockRejectedValueOnce(new Error('fal request failed (402)'))
      ask({ photo: 1, name: 'sofa' })
      const ctx = createToolContext(viewport())
      ctx.photos.push('data:image/jpeg;base64,PHOTO')
      const { messages } = await sendMessage([], 'x', ctx)
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: 'fal request failed (402)' })
      expect(ctx.made.size).toBe(0)
    })
  })

  it('reports measured sizes in metres and in feet and inches, and says when nothing is named', async () => {
    const measured = { name: 'sofa', size: [1.95, 0.41, 0.5] as [number, number, number], min: [-1, 0, -0.25] as [number, number, number], max: [0.95, 0.41, 0.25] as [number, number, number] }
    const calls = [reply([toolUse('a', 'measure_scene')], 'tool_use'), reply([toolUse('b', 'measure_scene')], 'tool_use'), reply([], 'end_turn')]
    vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    const v = viewport({ measure: vi.fn().mockResolvedValueOnce([measured]).mockResolvedValueOnce([]) })
    const { messages } = await sendMessage([], 'x', createToolContext(v))
    expect((messages[2].content as Block[])[0]).toMatchObject({
      content: 'sofa: 1.95 m (6 ft 4.8 in) wide, 0.41 m (1 ft 4.1 in) high, 0.5 m (1 ft 7.7 in) deep. Spans x -1 m to 0.95 m, z -0.25 m to 0.25 m, y 0 m to 0.41 m.',
    })
    expect((messages[4].content as Block[])[0]).toMatchObject({ content: expect.stringContaining('Set .name') })
  })

  describe('set_material', () => {
    const ask = (...inputs: Record<string, unknown>[]) => {
      const calls = [...inputs.map((input, i) => reply([toolUse(`t${i}`, 'set_material', input)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }

    it('changes a look and tells the model that sizes did not change', async () => {
      ask({ target: 'floor', color: '#B98C5A', texture: 'planks' })
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(v.setMaterial).toHaveBeenCalledWith({ target: 'floor', color: '#b98c5a', texture: 'planks' })
      expect(resultOf(messages, 2).content).toContain('Changed the floor (1 piece): color #b98c5a, texture planks.')
      expect(resultOf(messages, 2).content).toContain('Sizes and positions are unchanged.')
    })

    it('lists what exists when the target is unknown, so the model can try again', async () => {
      ask({ target: 'couch', color: '#112233' })
      const v = viewport({ setMaterial: vi.fn(async () => ({ changed: 0, targets: ['floor', 'walls', 'sofa'] })) })
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: 'Nothing in the scene is called "couch". You can change: floor, walls, sofa.' })
    })

    it('refuses a bad request without touching the scene, and ignores anything that is not a look', async () => {
      ask({ target: 'floor', color: 'oak' }, { target: 'sofa', texture: 'planks' }, { target: 'sofa', color: '#112233', scale: 5 })
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: expect.stringContaining('hex colour') })
      expect(resultOf(messages, 4)).toMatchObject({ is_error: true, content: expect.stringContaining('floor only') })
      expect(v.setMaterial).toHaveBeenCalledTimes(1)
      expect(v.setMaterial).toHaveBeenCalledWith({ target: 'sofa', color: '#112233' }) // the scale never gets through
    })
  })

  describe('compare_look', () => {
    const ask = (...names: string[]) => {
      const calls = [...names.map((name, i) => reply([toolUse(`t${i}`, name)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }

    it('has nothing to compare until a photoreal render has been made', async () => {
      vi.mocked(sideBySide).mockClear()
      ask('compare_look')
      const { messages } = await sendMessage([], 'x', createToolContext(viewport()))
      expect(resultOf(messages, 2).content).toBe('There is no photoreal render yet. Call render_photoreal first.')
      expect(sideBySide).not.toHaveBeenCalled()
    })

    it('puts the newest render beside a fresh screenshot of the scene, in one picture, for free', async () => {
      vi.mocked(sideBySide).mockClear()
      vi.mocked(renderPhotoreal).mockClear()
      const calls = [
        reply([toolUse('r', 'render_photoreal', { style: 'oak floor' })], 'tool_use'),
        reply([toolUse('c', 'compare_look')], 'tool_use'),
        reply([], 'end_turn'),
      ]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(sideBySide).toHaveBeenCalledWith('data:image/jpeg;base64,RENDER', 'data:image/jpeg;base64,AAAA')
      expect(renderPhotoreal).toHaveBeenCalledTimes(1) // comparing does not call fal again
      const content = resultOf(messages, 4).content as Block[]
      expect(content[0]).toEqual({ type: 'text', text: COMPARE_CAPTION })
      expect(content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'SIDEBYSIDE' } })
      expect(content[2]).toMatchObject({ text: expect.stringContaining('Sizes and positions stay as measured') })
    })
  })

  describe('set_camera', () => {
    const ask = (...inputs: Record<string, unknown>[]) => {
      const calls = [...inputs.map((input, i) => reply([toolUse(`t${i}`, 'set_camera', input)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }

    it('moves the camera and tells the model where it is and whether that is inside the room', async () => {
      ask({ position: [0, 1.6, 2], look_at: [0, 1, -2.5], fov: 70 })
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(v.setCamera).toHaveBeenCalledWith({ mode: 'eye', position: [0, 1.6, 2], lookAt: [0, 1, -2.5], fov: 70 })
      expect(resultOf(messages, 2).content).toBe('The camera is at (0, 1.6, 2) looking at (0, 1, -2.5), field of view 70 degrees. It is inside the room.')
    })

    it('warns the model when it put the camera outside the room', async () => {
      ask({ position: [0, 1.6, 20], look_at: [0, 1, 0] })
      const v = viewport({ setCamera: vi.fn(async () => ({ inside: false })) })
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(resultOf(messages, 2).content).toContain('outside the room')
    })

    it('goes back to the overview', async () => {
      ask({ mode: 'overview' })
      const v = viewport({ setCamera: vi.fn(async () => ({ inside: null })) })
      await sendMessage([], 'x', createToolContext(v))
      expect(v.setCamera).toHaveBeenCalledWith({ mode: 'overview' })
    })

    it('refuses a bad request without moving the camera, and says why', async () => {
      ask({ position: [0, 1.6, 2] }, { position: [0, 160, 20000], look_at: [0, 1, 0] })
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v))
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: expect.stringContaining('look_at must be three numbers') })
      expect(resultOf(messages, 4)).toMatchObject({ is_error: true, content: expect.stringContaining('position must be three numbers') })
      expect(v.setCamera).not.toHaveBeenCalled()
    })
  })

  describe('read_floor_plan', () => {
    const ask = (...inputs: Record<string, unknown>[]) => {
      const calls = [...inputs.map((input, i) => reply([toolUse(`t${i}`, 'read_floor_plan', input)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }
    const withPlan = () => {
      const ctx = createToolContext(viewport())
      ctx.photos.push('data:image/jpeg;base64,SMALL')
      ctx.plans.push('data:image/jpeg;base64,LARGE')
      return ctx
    }

    it('reads the larger copy of the plan with the given width, and returns what was found with a picture', async () => {
      vi.mocked(readFloorPlan).mockClear()
      ask({ photo: 1, overall_width_m: 10 })
      const { messages } = await sendMessage([], 'x', withPlan())
      expect(readFloorPlan).toHaveBeenCalledWith('data:image/jpeg;base64,LARGE', { axis: 'width', metres: 10 }, undefined)
      expect(resultOf(messages, 2).content).toEqual([
        { type: 'text', text: PLAN_CAPTION },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'OVERLAY' } },
        { type: 'text', text: 'Found 4 walls.' },
      ])
    })

    it('takes the depth instead, or no length at all', async () => {
      vi.mocked(readFloorPlan).mockClear()
      ask({ photo: 1, overall_depth_m: 7 }, { photo: 1 })
      await sendMessage([], 'x', withPlan())
      expect(vi.mocked(readFloorPlan).mock.calls.map((c) => c[1])).toEqual([{ axis: 'depth', metres: 7 }, undefined])
    })

    it('refuses both lengths, a length that is not positive, and a photo that was never attached', async () => {
      vi.mocked(readFloorPlan).mockClear()
      ask({ photo: 1, overall_width_m: 10, overall_depth_m: 7 }, { photo: 1, overall_width_m: -2 }, { photo: 2, overall_width_m: 5 })
      const { messages } = await sendMessage([], 'x', withPlan())
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: expect.stringContaining('not both') })
      expect(resultOf(messages, 4)).toMatchObject({ is_error: true, content: expect.stringContaining('positive') })
      expect(resultOf(messages, 6).content).toContain('There is no photo 2')
      expect(readFloorPlan).not.toHaveBeenCalled()
    })

    it('tells the model when the image cannot be read', async () => {
      vi.mocked(readFloorPlan).mockRejectedValueOnce(new Error('The image could not be decoded'))
      ask({ photo: 1 })
      const { messages } = await sendMessage([], 'x', withPlan())
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: 'The image could not be decoded' })
    })
  })

  describe('render_photoreal', () => {
    const ask = (...inputs: Record<string, unknown>[]) => {
      const calls = [...inputs.map((input, i) => reply([toolUse(`t${i}`, 'render_photoreal', input)], 'tool_use')), reply([], 'end_turn')]
      vi.stubGlobal('fetch', vi.fn(async () => calls.shift()!))
    }
    const resultOf = (messages: Message[], i: number) => (messages[i].content as Block[])[0] as Block & { type: 'tool_result' }

    it('sends a larger screenshot of the scene and the style to fal, and returns the picture with a caption', async () => {
      vi.mocked(renderPhotoreal).mockClear()
      ask({ style: 'oak floor, evening light' })
      const v = viewport()
      const { messages } = await sendMessage([], 'x', createToolContext(v, 'pw'))
      expect(v.screenshot).toHaveBeenCalledWith(1024)
      expect(renderPhotoreal).toHaveBeenCalledWith(['data:image/jpeg;base64,AAAA'], 'oak floor, evening light', 'pw')
      expect(resultOf(messages, 2).content).toEqual([
        { type: 'text', text: RENDER_CAPTION },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'RENDER' } },
      ])
    })

    it('adds an attached photo as the second image, and refuses one that was never attached', async () => {
      vi.mocked(renderPhotoreal).mockClear()
      ask({ style: 'x', photo: 1 }, { style: 'x', photo: 3 })
      const ctx = createToolContext(viewport())
      ctx.photos.push('data:image/jpeg;base64,PHOTO')
      const { messages } = await sendMessage([], 'x', ctx)
      expect(renderPhotoreal).toHaveBeenCalledTimes(1)
      expect(vi.mocked(renderPhotoreal).mock.calls[0][0]).toEqual(['data:image/jpeg;base64,AAAA', 'data:image/jpeg;base64,PHOTO'])
      expect(resultOf(messages, 4).content).toContain('There is no photo 3')
    })

    it('stops at two renders for one message, since each is billed, and allows more for the next message', async () => {
      vi.mocked(renderPhotoreal).mockClear()
      ask({ style: 'a' }, { style: 'b' }, { style: 'c' })
      const ctx = createToolContext(viewport())
      const { messages } = await sendMessage([], 'x', ctx)
      expect(renderPhotoreal).toHaveBeenCalledTimes(2)
      expect(resultOf(messages, 6).content).toContain('Already made 2')
      ask({ style: 'd' })
      await sendMessage(messages, 'again please', ctx)
      expect(renderPhotoreal).toHaveBeenCalledTimes(3)
    })

    it('needs a style, and tells the model when fal fails', async () => {
      vi.mocked(renderPhotoreal).mockClear()
      vi.mocked(renderPhotoreal).mockRejectedValueOnce(new Error('fal request failed (402)'))
      ask({ style: '' }, { style: 'x' })
      const { messages } = await sendMessage([], 'x', createToolContext(viewport()))
      expect(resultOf(messages, 2)).toMatchObject({ is_error: true, content: expect.stringContaining('style is required') })
      expect(resultOf(messages, 4)).toMatchObject({ is_error: true, content: 'fal request failed (402)' })
    })
  })

  it('stops a model that never stops calling tools', async () => {
    const upstream = vi.fn(async () => reply([toolUse('a', 'render_viewport', { code: '' })], 'tool_use'))
    vi.stubGlobal('fetch', upstream)
    expect((await sendMessage([], 'x', createToolContext(viewport(), ''))).stoppedEarly).toBe(true)
    expect(upstream).toHaveBeenCalledTimes(8)
  })

  it('sends the password, and throws with the route\'s reason when refused', async () => {
    const upstream = vi.fn(async () => new Response('{"error":"Wrong or missing password."}', { status: 401 }))
    vi.stubGlobal('fetch', upstream)
    const error = await sendMessage([], 'x', createToolContext(viewport(), 'pw')).catch((e) => e)
    expect(error).toBeInstanceOf(AgentError)
    expect(error).toMatchObject({ status: 401, message: 'Request failed (401): Wrong or missing password' })
    const init = (upstream.mock.calls[0] as unknown as [string, RequestInit])[1]
    expect((init.headers as Record<string, string>)['X-App-Password']).toBe('pw')
  })

  it('leaves the caller\'s history untouched', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply([{ type: 'text', text: 'hi' }], 'end_turn')))
    const history: Message[] = [{ role: 'user', content: 'before' }, { role: 'assistant', content: 'ok' }]
    await sendMessage(history, 'now', createToolContext(viewport(), ''))
    expect(history).toHaveLength(2)
  })
})

describe('withLatestScreenshotOnly', () => {
  const shot = (id: string): Message => ({
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: id } }] }],
  })

  it('keeps the newest screenshot and replaces the older ones', () => {
    const out = withLatestScreenshotOnly([shot('old'), { role: 'assistant', content: 'x' }, shot('new')])
    expect(JSON.stringify(out[0])).toContain('an earlier screenshot')
    expect(JSON.stringify(out[0])).not.toContain('"data"')
    expect(out[2]).toEqual(shot('new'))
  })
})
