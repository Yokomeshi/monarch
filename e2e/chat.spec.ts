import { test, expect } from '@playwright/test'

// The model is replaced by a script of replies, so this tests everything else: the chat, the
// sandboxed viewport running the model's code in real WebGL, and the screenshot sent back.
const ROOM = `
const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.1, 5), new THREE.MeshStandardMaterial({ color: 0xc08a50 }))
scene.add(floor)
const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 2.5, 0.1), new THREE.MeshStandardMaterial({ color: 0x2255aa }))
wall.position.set(0, 1.25, -2.5)
scene.add(wall)
`

test('draws the scene the model writes, shows it back to the model, and shows its answer', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    { content: [{ type: 'text', text: 'Drawing it.' }, { type: 'tool_use', id: 't1', name: 'render_viewport', input: { code: ROOM } }], stop_reason: 'tool_use' },
    { content: [{ type: 'tool_use', id: 't2', name: 'screenshot_viewport', input: {} }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Built a 4 x 5 m room.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })

  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('a 4 x 5 m room')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Built a 4 x 5 m room.')).toBeVisible()
  expect(sent).toHaveLength(3)

  // The render succeeded, and the model was sent a picture (a JPEG of the viewport, not an empty one).
  const renderResult = (sent[1].messages.at(-1)!.content as { content: unknown }[])[0].content
  expect(renderResult).toBe('ok')
  const picture = (sent[2].messages.at(-1)!.content as { content: { source: { data: string } }[] }[])[0].content[0].source.data
  expect(picture.length).toBeGreaterThan(2000)

  expect(errors, 'errors logged by the page').toEqual([])
})

test('tells the model about code that throws, so it can fix it', async ({ page }) => {
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'render_viewport', input: { code: 'scene.add(new THREE.Nope())' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Fixed.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('x')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Fixed.')).toBeVisible()
  const result = (sent[1].messages.at(-1)!.content as { content: string; is_error: boolean }[])[0]
  expect(result.is_error).toBe(true)
  expect(result.content).toContain('Nope')
})

test('shows the route\'s reason when the server is not set up', async ({ page }) => {
  await page.route('**/agent', (route) => route.fulfill({ status: 500, json: { error: 'The server is not configured for Claude.' } }))
  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('hello')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByRole('alert')).toContainText('The server is not configured for Claude')
  await expect(page.getByLabel('Message')).toHaveValue('hello') // not lost
})

/** A minimal GLB: one 0.5 x 0.8 x 0.4 m box, off-centre, so the viewport has to stand it on the floor. */
function boxGlb(): Buffer {
  const [w, h, d] = [0.5, 0.8, 0.4]
  const corners = [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z) => [x * w + 3, y * h + 2, z * d])))
  const positions = Buffer.from(new Float32Array(corners.flat()).buffer)
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
  const indices = Buffer.from(new Uint16Array(quads.flatMap(([a, b, c, e]) => [a, b, c, a, c, e])).buffer)
  const bin = Buffer.concat([positions, indices])
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', min: [3, 2, 0], max: [3 + w, 2 + h, d] },
      { bufferView: 1, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: indices.length }],
    buffers: [{ byteLength: bin.length }],
  }
  const pad = (b: Buffer, fill: number) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)])
  const jsonChunk = pad(Buffer.from(JSON.stringify(json)), 0x20)
  const binChunk = pad(bin, 0)
  const header = Buffer.alloc(12)
  header.write('glTF', 0, 'ascii')
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8)
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(body.length, 0)
    head.write(type, 4, 'ascii')
    return Buffer.concat([head, body])
  }
  return Buffer.concat([header, chunk('JSON', jsonChunk), chunk('BIN\0', binChunk)])
}

test('turns an attached photo into a 3D model the scene can use', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const sent: { messages: { role: string; content: unknown }[] }[] = []
  const script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'model_from_photo', input: { photo: 1, name: 'cabinet' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'tool_use', id: 't2', name: 'render_viewport', input: { code: 'const c = models.cabinet.clone(); c.position.set(1, 0, 0); scene.add(c)' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'The cabinet is in the room.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  // fal: queued, finished at once, and the model file is on its own host.
  let falJobs = 0
  await page.route('**/fal**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      falJobs++
      return route.fulfill({ json: { status_url: 'https://queue.fal.run/x/requests/1/status', response_url: 'https://queue.fal.run/x/requests/1' } })
    }
    const url = new URL(request.url()).searchParams.get('url') ?? ''
    await route.fulfill({ json: url.endsWith('/status') ? { status: 'COMPLETED' } : { model_mesh: { url: 'https://fal.test/cabinet.glb' } } })
  })
  await page.route('https://fal.test/cabinet.glb', (route) => route.fulfill({ body: boxGlb(), contentType: 'model/gltf-binary', headers: { 'Access-Control-Allow-Origin': '*' } }))

  await page.goto('/chat.html')
  await page.locator('input[type=file]').setInputFiles('e2e/fixtures/plan.png')
  await expect(page.getByAltText('Attached photo 1')).toBeVisible()
  await page.getByLabel('Message').fill('make a model of this cabinet')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('The cabinet is in the room.')).toBeVisible()
  expect(falJobs).toBe(1)

  // The model saw the photo, numbered, in the user's message.
  const first = sent[0].messages[0].content as { type: string; text?: string }[]
  expect(first.map((b) => b.type)).toEqual(['text', 'image', 'text'])
  expect(first[0].text).toBe('Photo 1:')

  // The viewport read the file and reported its real size, standing on the floor.
  const loaded = (sent[1].messages.at(-1)!.content as { content: string; is_error?: boolean }[])[0]
  expect(loaded.is_error).toBeUndefined()
  expect(loaded.content).toContain('0.5 m wide (x), 0.4 m deep (z), 0.8 m tall (y)')
  // And scene code could use it.
  expect((sent[2].messages.at(-1)!.content as { content: string }[])[0].content).toBe('ok')
  expect(errors, 'errors logged by the page').toEqual([])
})

test('builds a room, fits items to exact sizes, and measures them back', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const code = `
    room(4, 5, 2.5)
    const sofaShape = new THREE.BoxGeometry(1, 1, 1)
    sofaShape.translate(0, 0.5, 0) // lowest point at the origin
    const sofa = new THREE.Mesh(sofaShape, new THREE.MeshStandardMaterial({ color: 0x6b7f99 }))
    sofa.name = 'sofa'
    fit(sofa, { x: 1.95, y: 0.41, z: 0.5 })
    sofa.position.set(0, 0, -2.2)
    scene.add(sofa)
    const crate = new THREE.Mesh(new THREE.BoxGeometry(2, 3, 4), new THREE.MeshStandardMaterial({ color: 0xaa7744 }))
    crate.name = 'crate'
    fit(crate, { x: 1 }) // only the width is given: the rest follows, so it is not squashed
    crate.position.set(1, 0.75, 0.5)
    scene.add(crate)`
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'render_viewport', input: { code } }], stop_reason: 'tool_use' },
    { content: [{ type: 'tool_use', id: 't2', name: 'measure_scene', input: {} }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Checked.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('a 4 x 5 m room with a 195 x 50 x 41 cm sofa')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Checked.')).toBeVisible()

  const render = (sent[1].messages.at(-1)!.content as { content: string }[])[0].content
  expect(render).toBe('ok')
  const report = (sent[2].messages.at(-1)!.content as { content: string }[])[0].content
  expect(report).toContain('room: 4 m (13 ft 1.5 in) wide, 2.5 m (8 ft 2.4 in) high, 5 m (16 ft 4.9 in) deep.')
  expect(report).toContain('sofa: 1.95 m (6 ft 4.8 in) wide, 0.41 m (1 ft 4.1 in) high, 0.5 m (1 ft 7.7 in) deep.')
  expect(report).toContain('y 0 m to 0.41 m') // standing on the floor
  expect(report).toContain('crate: 1 m (3 ft 3.4 in) wide, 1.5 m (4 ft 11.1 in) high, 2 m (6 ft 6.7 in) deep.')
  expect(errors, 'errors logged by the page').toEqual([])
})

test('shows the photoreal render in the chat, made from a screenshot of the scene', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    { content: [{ type: 'tool_use', id: 't1', name: 'render_viewport', input: { code: 'room(4, 5, 2.5)' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'tool_use', id: 't2', name: 'render_photoreal', input: { style: 'oak floor, warm evening light' } }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Here is the photoreal view.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  let renderBody: { prompt: string; images: string[] } | undefined
  await page.route('**/render', async (route) => {
    renderBody = route.request().postDataJSON()
    await route.fulfill({ json: { images: [{ url: 'https://fal.test/out.png' }] } })
  })
  // A 1 x 1 PNG stands in for the picture.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  await page.route('https://fal.test/out.png', (route) => route.fulfill({ body: png, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }))

  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('a 4 x 5 m room, make it photoreal')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Here is the photoreal view.')).toBeVisible()

  // The user sees the picture. fal was sent one screenshot of the scene, and the style.
  await expect(page.getByAltText('Photoreal render of the scene')).toBeVisible()
  expect(renderBody!.prompt).toBe('oak floor, warm evening light')
  expect(renderBody!.images).toHaveLength(1)
  expect(renderBody!.images[0].startsWith('data:image/jpeg;base64,')).toBe(true)

  // The model got the picture back, to judge for itself.
  const result = (sent[2].messages.at(-1)!.content as { content: { type: string }[] }[])[0].content
  expect(result.map((b) => b.type)).toEqual(['text', 'image'])
  expect(errors, 'errors logged by the page').toEqual([])
})

test('sets the time of day and weather, so noon is bright and night is dark', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const scene = (atmosphere: string) => `
    room(4, 5, 2.5)
    const sofaShape = new THREE.BoxGeometry(1, 1, 1)
    sofaShape.translate(0, 0.5, 0)
    const sofa = new THREE.Mesh(sofaShape, new THREE.MeshStandardMaterial({ color: 0x6b7f99 }))
    fit(sofa, { x: 1.95, y: 0.41, z: 0.5 })
    sofa.position.set(0, 0, -1)
    scene.add(sofa)
    ${atmosphere}`
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    tool('a', 'render_viewport', { code: scene('atmosphere({ hour: 12 })') }),
    tool('b', 'screenshot_viewport', {}),
    tool('c', 'render_viewport', { code: scene('atmosphere({ hour: 23 })') }),
    tool('d', 'screenshot_viewport', {}),
    tool('e', 'render_viewport', { code: scene("atmosphere({ hour: 9, weather: 'fog' })") }),
    tool('f', 'screenshot_viewport', {}),
    { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('noon, then night, then fog')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Done.')).toBeVisible({ timeout: 30_000 })

  const last = (call: number) => (sent[call].messages.at(-1)!.content as { content: unknown }[])[0].content
  const picture = (call: number) => (last(call) as { source: { data: string } }[])[0].source.data
  // Average brightness (0 to 255) of what the viewport showed the model.
  const brightness = (data: string) =>
    page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/jpeg;base64,${b64}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = c.height = 32
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, 32, 32)
      const px = g.getImageData(0, 0, 32, 32).data
      let sum = 0
      for (let i = 0; i < px.length; i += 4) sum += (px[i] + px[i + 1] + px[i + 2]) / 3
      return sum / (px.length / 4)
    }, data)
  const [noon, night, fog] = [await brightness(picture(2)), await brightness(picture(4)), await brightness(picture(6))]
  expect(noon).toBeGreaterThan(night + 60)
  expect(Math.abs(fog - noon)).toBeGreaterThan(3) // fog really changed the picture

  expect(last(1)).toBe('ok') // the render that set the noon atmosphere
  expect(errors, 'errors logged by the page').toEqual([])
})

test('explains bad atmosphere options to the model', async ({ page }) => {
  const tool = (id: string, code: string) => ({ content: [{ type: 'tool_use', id, name: 'render_viewport', input: { code } }], stop_reason: 'tool_use' })
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    tool('a', "atmosphere({ hour: 'noon' })"),
    tool('b', "atmosphere({ hour: 12, weather: 'snow' })"),
    { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('x')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Done.')).toBeVisible()
  const result = (call: number) => (sent[call].messages.at(-1)!.content as { content: string; is_error: boolean }[])[0]
  expect(result(1)).toMatchObject({ is_error: true, content: expect.stringContaining('atmosphere: hour must be a number') })
  expect(result(2)).toMatchObject({ is_error: true, content: expect.stringContaining("weather must be 'clear'") })
})

// fixtures/plan-openings.png: 1200 x 900 px at 100 px per metre. Three rooms in a 10 m x 7 m shell; a door in
// the bottom wall, a window in the right wall, and two plain openings in the partitions.
test('reads a floor plan into walls in metres, which the scene then builds and measures', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  type Wall = { id: number; start: [number, number]; end: [number, number]; thickness: number; openings: { id: string; position: number; width: number; kind?: string }[] }
  const sent: { messages: { content: unknown }[] }[] = []
  const resultText = (call: number) => {
    const blocks = (sent[call].messages.at(-1)!.content as { content: string | { type: string; text?: string }[] }[])[0].content
    return typeof blocks === 'string' ? blocks : blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  }
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  // The model's later steps depend on what the reader returned, as they would in real use.
  const reply = (call: number) => {
    if (call === 0) return tool('a', 'read_floor_plan', { photo: 1 })
    if (call === 1) return tool('b', 'read_floor_plan', { photo: 1, overall_width_m: 10 })
    if (call === 2) {
      const list: Wall[] = JSON.parse(resultText(2).split('\n').at(-1)!)
      // The windows and doors, as the model would decide from the picture: the opening on the right wall is the window.
      for (const wall of list) for (const o of wall.openings) o.kind = wall.start[0] > 4 && wall.start[0] === wall.end[0] ? 'window' : 'door'
      return tool('c', 'render_viewport', { code: `walls(${JSON.stringify(list)}, { height: 1.2 })` })
    }
    if (call === 3) return tool('d', 'measure_scene', {})
    return { content: [{ type: 'text', text: 'Built from the plan.' }], stop_reason: 'end_turn' }
  }
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: reply(sent.length - 1) })
  })

  await page.goto('/chat.html')
  await page.locator('input[type=file]').setInputFiles('e2e/fixtures/plan-openings.png')
  await expect(page.getByAltText('Attached photo 1')).toBeVisible()
  await page.getByLabel('Message').fill('build this plan, it is 10 m wide')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Built from the plan.')).toBeVisible({ timeout: 30_000 })

  // Without a scale it asks for one, and gives no sizes.
  expect(resultText(1)).toContain('no scale')
  expect(resultText(1)).toContain('overall_width_m or overall_depth_m')
  // With one: the six walls and four openings of the fixture, 10 x 7 m overall.
  expect(resultText(2)).toContain('Found 6 walls and 4 openings')
  expect(resultText(2)).toContain('10 m (32 ft 9.7 in) wide (x) by 7 m (22 ft 11.6 in) deep (z)')
  // The picture of what was found is shown to the user in the chat.
  await expect(page.getByAltText('Floor plan with the walls and openings found').first()).toBeVisible()
  // The scene built from it has the plan's outer size, at the cut height.
  expect((sent[3].messages.at(-1)!.content as { content: string }[])[0].content).toBe('ok')
  expect(resultText(4)).toMatch(/walls: 10 m \(32 ft 9\.7 in\) wide, 1\.2 m \(3 ft 11\.2 in\) high, 7 m \(22 ft 11\.6 in\) deep/)
  expect(errors, 'errors logged by the page').toEqual([])
})

test('shows photoreal renders large in the viewport, with tabs and thumbnails to flip between them', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const sent: { messages: { content: unknown }[] }[] = []
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const script = [
    tool('a', 'render_viewport', { code: 'room(4, 5, 2.5)' }),
    tool('b', 'render_photoreal', { style: 'first' }),
    tool('c', 'render_photoreal', { style: 'second' }),
    tool('d', 'screenshot_viewport', {}),
    { content: [{ type: 'text', text: 'Two renders done.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  // Two different one-pixel pictures: red, then blue.
  const pictures = ['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4IycHAALyARlzRAvLAAAAAElFTkSuQmCC', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQk7sDAAF2ARnb6787AAAAAElFTkSuQmCC']
  let made = 0
  await page.route('**/render', async (route) => {
    await route.fulfill({ json: { images: [{ url: `https://fal.test/out${++made}.png` }] } })
  })
  for (const [i, data] of pictures.entries()) {
    await page.route(`https://fal.test/out${i + 1}.png`, (route) => route.fulfill({ body: Buffer.from(data, 'base64'), contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }))
  }

  await page.goto('/chat.html')
  await expect(page.getByRole('tab')).toHaveCount(0) // nothing to show yet
  await page.getByLabel('Message').fill('make two renders')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Two renders done.')).toBeVisible()

  const large = page.getByAltText('Photoreal render, shown large')
  const thumbs = page.getByRole('button', { name: /Show render \d in the viewport/ })
  await expect(thumbs).toHaveCount(2)
  // The newest render is shown large, in the viewport, with a way to save it.
  await expect(page.getByRole('tab', { name: 'Photoreal' })).toHaveAttribute('aria-selected', 'true')
  await expect(large).toBeVisible()
  await expect(large).toHaveAttribute('src', /data:image\/png;base64,iVBORw0KGgoAAAANSUhE/)
  await expect(page.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /^data:image\/png/)

  // The first thumbnail brings back the first render.
  await thumbs.first().click()
  await expect(large).toHaveAttribute('src', /data:image\/png;base64,iVBORw0KGgoAAAANSUhE/)

  // The 3D tab shows the live scene again, and the picture is out of the way.
  await page.getByRole('tab', { name: '3D' }).click()
  await expect(large).toBeHidden()
  await expect(page.locator('iframe')).toBeVisible()

  // The model's screenshot, taken while the Photoreal tab was showing, was of a real scene, not an empty page.
  const shot = (sent[4].messages.at(-1)!.content as { content: { source: { data: string } }[] }[])[0].content[0].source.data
  expect(shot.length).toBeGreaterThan(4000)
  expect(errors, 'errors logged by the page').toEqual([])
})

test('puts the camera inside a room at eye level, lets the user look around, and double-click returns to the overview', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const code = `
    room(4, 5, 2.5)
    const shape = new THREE.BoxGeometry(1, 1, 1)
    shape.translate(0, 0.5, 0)
    const sofa = new THREE.Mesh(shape, new THREE.MeshStandardMaterial({ color: 0xcc2222 }))
    sofa.name = 'sofa'
    fit(sofa, { x: 2.6, y: 0.9, z: 0.9 })
    sofa.position.set(0, 0, -2)
    scene.add(sofa)`
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' })
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    tool('a', 'render_viewport', { code }),
    tool('b', 'screenshot_viewport', {}), // the overview
    tool('c', 'set_camera', { position: [0, 1.6, 12], look_at: [0, 1, 0] }), // outside the room
    tool('d', 'set_camera', { position: [0, 1.6, 2.2], look_at: [0, 0.8, -2], fov: 70 }), // inside, facing the sofa
    tool('e', 'screenshot_viewport', {}),
    text('Camera set.'),
    tool('f', 'screenshot_viewport', {}), // after the user dragged to look around
    text('Looked around.'),
    tool('g', 'screenshot_viewport', {}), // after the user double-clicked
    text('Back to the overview.'),
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  const result = (call: number) => (sent[call].messages.at(-1)!.content as { content: string | { source: { data: string } }[] }[])[0].content
  // The share of the picture that is the red sofa.
  const redShare = (call: number) =>
    page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/jpeg;base64,${b64}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, 64, 64)
      const px = g.getImageData(0, 0, 64, 64).data
      let red = 0
      for (let i = 0; i < px.length; i += 4) if (px[i] > 80 && px[i] > 1.8 * px[i + 1] && px[i] > 1.8 * px[i + 2]) red++
      return red / 4096
    }, (result(call) as { source: { data: string } }[])[0].source.data)
  const send = async (message: string, done: string) => {
    await page.getByLabel('Message').fill(message)
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByText(done)).toBeVisible()
  }

  await page.goto('/chat.html')
  await send('stand in the room facing the sofa', 'Camera set.')
  expect(result(3)).toContain('outside the room, so the walls will block the view')
  expect(result(4)).toContain('It is inside the room.')
  const overview = await redShare(2)
  const eyeLevel = await redShare(5)
  expect(eyeLevel).toBeGreaterThan(0.03)
  expect(eyeLevel, 'the sofa fills much more of the picture from inside').toBeGreaterThan(overview * 2)

  // Dragging looks around from where the camera stands: the sofa leaves the picture.
  const box = (await page.locator('iframe').boundingBox())!
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + 300, cy, { steps: 10 })
  await page.mouse.up()
  await send('what is to the side?', 'Looked around.')
  expect(await redShare(7)).toBeLessThan(eyeLevel * 0.3)

  // Double-click goes back to the view of the whole scene.
  await page.mouse.dblclick(cx, cy)
  await send('and now?', 'Back to the overview.')
  expect(Math.abs((await redShare(9)) - overview)).toBeLessThan(0.01)
  expect(errors, 'errors logged by the page').toEqual([])
})

test('changes how things look without touching sizes, and keeps the look when the scene is redrawn', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const code = `
    room(4, 5, 2.5)
    const shape = new THREE.BoxGeometry(1, 1, 1)
    shape.translate(0, 0.5, 0)
    const sofa = new THREE.Mesh(shape, new THREE.MeshStandardMaterial({ color: 0x6b7f99 }))
    sofa.name = 'sofa'
    fit(sofa, { x: 1.95, y: 0.41, z: 0.5 })
    sofa.position.set(0, 0, -2)
    scene.add(sofa)`
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    tool('a', 'render_viewport', { code }),
    tool('b', 'set_material', { target: 'floor', color: '#2a8f2a' }),
    tool('c', 'screenshot_viewport', {}),
    tool('d', 'render_viewport', { code }), // the scene is rebuilt from scratch
    tool('e', 'screenshot_viewport', {}),
    tool('f', 'set_material', { target: 'couch', color: '#112233' }), // there is no couch
    tool('g', 'measure_scene', {}),
    { content: [{ type: 'text', text: 'Looks changed.' }], stop_reason: 'end_turn' },
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  const content = (call: number) => (sent[call].messages.at(-1)!.content as { content: string | { source: { data: string } }[]; is_error?: boolean }[])[0]
  const greenShare = (call: number) =>
    page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/jpeg;base64,${b64}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = c.height = 64
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, 64, 64)
      const px = g.getImageData(0, 0, 64, 64).data
      let n = 0
      for (let i = 0; i < px.length; i += 4) if (px[i + 1] > 60 && px[i + 1] > 1.3 * px[i] && px[i + 1] > 1.3 * px[i + 2]) n++
      return n / 4096
    }, (content(call).content as { source: { data: string } }[])[0].source.data)

  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('make the floor green')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Looks changed.')).toBeVisible()

  expect(content(2).content).toContain('Changed the floor (1 piece): color #2a8f2a.')
  const before = await greenShare(3)
  expect(before, 'the floor is green').toBeGreaterThan(0.05)
  // The scene was rebuilt from the same code, which makes a tan floor, and the look was applied again.
  expect(Math.abs((await greenShare(5)) - before)).toBeLessThan(0.02)
  // An unknown target lists what exists.
  expect(content(6)).toMatchObject({ is_error: true })
  expect(content(6).content).toContain('Nothing in the scene is called "couch". You can change: ')
  for (const name of ['floor', 'ceiling', 'walls', 'sofa']) expect(content(6).content).toContain(name)
  // Sizes did not move.
  expect(content(7).content).toContain('sofa: 1.95 m (6 ft 4.8 in) wide, 0.41 m (1 ft 4.1 in) high, 0.5 m (1 ft 7.7 in) deep.')
  expect(errors, 'errors logged by the page').toEqual([])
})

test('gives the floor a plank texture, and compares a photoreal render with the scene in one picture', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' })
  const sent: { messages: { content: unknown }[] }[] = []
  const script = [
    tool('a', 'render_viewport', { code: 'room(4, 5, 2.5)' }),
    tool('b', 'render_photoreal', { style: 'oak floor' }),
    tool('c', 'compare_look', {}),
    tool('d', 'set_camera', { position: [0, 2.2, 0.5], look_at: [0, 0, 0.3], fov: 70 }), // looking down at the floor
    text('Compared.'),
    tool('e', 'set_material', { target: 'floor', color: '#b98c5a' }),
    tool('f', 'screenshot_viewport', {}),
    tool('g', 'set_material', { target: 'floor', texture: 'planks' }), // the colour set above is kept
    tool('h', 'screenshot_viewport', {}),
    text('Planks done.'),
  ]
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  await page.route('**/render', (route) => route.fulfill({ json: { images: [{ url: 'https://fal.test/oak.png' }] } }))
  await page.route('https://fal.test/oak.png', (route) => route.fulfill({ body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYNy0FAAPOAbl9dZOCAAAAAElFTkSuQmCC', 'base64'), contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }))
  const blocks = (call: number) => (sent[call].messages.at(-1)!.content as { content: string | { type: string; text?: string; source?: { data: string } }[] }[])[0].content as { type: string; text?: string; source?: { data: string } }[]
  // How much fine detail the picture has: the average change between neighbouring pixels. Small for a smooth
  // plain floor (walls and light change slowly), large for planks, whose gaps and shades change every few pixels.
  const detail = (call: number) =>
    page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/jpeg;base64,${b64}`
      await img.decode()
      const n = 192
      const c = document.createElement('canvas')
      c.width = c.height = n
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0, n, n)
      const px = g.getImageData(0, 0, n, n).data
      const at = (x: number, y: number) => px[(y * n + x) * 4] + px[(y * n + x) * 4 + 1] + px[(y * n + x) * 4 + 2]
      let sum = 0
      for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) sum += Math.abs(at(x + 1, y) - at(x, y)) + Math.abs(at(x, y + 1) - at(x, y))
      return sum / (n * n * 3)
    }, (blocks(call)[0] as unknown as { source: { data: string } }).source.data)

  await page.goto('/chat.html')
  await page.getByLabel('Message').fill('make it photoreal and compare')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Compared.')).toBeVisible()

  // One picture, with the render and the scene side by side, for the model and for the user.
  const compare = blocks(3)
  expect(compare.map((b) => b.type)).toEqual(['text', 'image', 'text'])
  expect(compare[0].text).toBe('Photoreal render on the left, the 3D scene now on the right.')
  expect(compare[1].source!.data.length).toBeGreaterThan(3000)
  await expect(page.getByAltText('Photoreal render beside the 3D scene')).toBeVisible()
  expect(compare[2].text).toContain('Sizes and positions stay as measured')

  await page.getByLabel('Message').fill('now the floor')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Planks done.')).toBeVisible()
  const [plain, planks] = [await detail(7), await detail(9)]
  expect(planks, 'planks are patterned, a plain colour is not').toBeGreaterThan(plain * 3)
  expect(planks).toBeGreaterThan(2)
  expect(errors, 'errors logged by the page').toEqual([])
})

// The same plan: the bed outline is 200 x 150 px (2 x 1.5 m) and the table 220 x 90 px (2.2 x 0.9 m).
test('finds furniture on a plan, and builds doors with leaves, windows with glass, and plain openings', async ({ page }) => {
  const errors: string[] = []
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))

  type Wall = { start: [number, number]; end: [number, number]; thickness: number; openings: { kind?: string }[] }
  type Furniture = { id: string; center: [number, number]; size: [number, number] }
  const sent: { messages: { content: unknown }[] }[] = []
  const resultText = (call: number) => {
    const blocks = (sent[call].messages.at(-1)!.content as { content: string | { type: string; text?: string }[] }[])[0].content
    return typeof blocks === 'string' ? blocks : blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  }
  const tool = (id: string, name: string, input: object) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' })
  const reply = (call: number) => {
    if (call === 0) return tool('a', 'read_floor_plan', { photo: 1, overall_width_m: 10 })
    if (call === 1) {
      const lines = resultText(1).split('\n')
      const walls: Wall[] = JSON.parse(lines.at(-1)!)
      const furniture: Furniture[] = JSON.parse(lines.at(-3)!)
      // As the model would decide from the picture: the door is in the bottom wall, the window in the right wall, the rest are doorways.
      for (const w of walls) {
        const kind = w.start[1] === w.end[1] && w.start[1] > 3 ? 'door' : w.start[0] === w.end[0] && w.start[0] > 4 ? 'window' : 'opening'
        for (const o of w.openings) o.kind = kind
      }
      const boxes = furniture.map((f, i) => `{ const g = new THREE.BoxGeometry(${f.size[0]}, 0.5, ${f.size[1]}); g.translate(0, 0.25, 0); const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x8a6a4a })); m.name = ${JSON.stringify(i === 0 ? 'bed' : 'table')}; m.position.set(${f.center[0]}, 0, ${f.center[1]}); scene.add(m) }`)
      return tool('b', 'render_viewport', { code: `walls(${JSON.stringify(walls)}, { height: 2.5 })\n${boxes.join('\n')}` })
    }
    if (call === 2) return tool('c', 'measure_scene', {})
    if (call === 3) return tool('d', 'set_material', { target: 'doors', color: '#8a5a2a' })
    if (call === 4) return tool('e', 'set_material', { target: 'windows', color: '#aaccee' })
    return { content: [{ type: 'text', text: 'Built.' }], stop_reason: 'end_turn' }
  }
  await page.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: reply(sent.length - 1) })
  })

  await page.goto('/chat.html')
  await page.locator('input[type=file]').setInputFiles('e2e/fixtures/plan-openings.png')
  await expect(page.getByAltText('Attached photo 1')).toBeVisible()
  await page.getByLabel('Message').fill('build this plan, it is 10 m wide')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Built.')).toBeVisible({ timeout: 30_000 })

  // Two furniture outlines, with the sizes drawn (within a few centimetres of JPEG blur).
  expect(resultText(1)).toContain('2 furniture outlines in green')
  const furniture: Furniture[] = JSON.parse(resultText(1).split('\n').at(-3)!)
  expect(furniture.map((f) => f.id)).toEqual(['f1', 'f2'])
  expect(furniture[0].size[0]).toBeCloseTo(2, 1)
  expect(furniture[0].size[1]).toBeCloseTo(1.5, 1)
  expect(furniture[1].size[0]).toBeCloseTo(2.2, 1)
  expect(furniture[1].size[1]).toBeCloseTo(0.9, 1)
  // The bed is in the bedroom (top left of the plan), the table in the living room (bottom right).
  expect(furniture[0].center[0]).toBeLessThan(0)
  expect(furniture[0].center[1]).toBeLessThan(0)
  expect(furniture[1].center[0]).toBeGreaterThan(0)
  expect(furniture[1].center[1]).toBeGreaterThan(0)

  // The scene was built, with the furniture standing in it.
  expect((sent[2].messages.at(-1)!.content as { content: string }[])[0].content).toBe('ok')
  expect(resultText(3)).toMatch(/bed: 2(\.0\d)? m .* wide, 0\.5 m .* high, 1\.5\d? m /)
  // One door leaf in the door's opening and one pane of glass in the window's. The two doorways are plain gaps with nothing in them.
  expect(resultText(4)).toContain('Changed the doors (1 piece)')
  expect(resultText(5)).toContain('Changed the windows (1 piece)')
  expect(errors, 'errors logged by the page').toEqual([])
})
