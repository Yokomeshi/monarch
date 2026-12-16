import { test as plain } from '@playwright/test'
import { click, colourAt, drawRoom, expect, setView, test, topView } from './helpers'

// The model is replaced by a script of replies. Everything else is real: the editor, its store,
// the 3D view and the picture of it.
type Sent = { app?: string; messages: { content: unknown }[] }
const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
const turn = (...content: object[]) => ({ content, stop_reason: content.some((c) => (c as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn' })
const say = (text: string) => turn({ type: 'text', text })
const results = (sent: Sent) => sent.messages.at(-1)!.content as { content: string | { type: string; source?: { data: string } }[]; is_error?: boolean }[]

// A 5 x 4 m room centred on the origin, with a door in the bottom wall.
const ROOM = {
  walls: [
    { start: [-2.5, -2], end: [2.5, -2] },
    { start: [2.5, -2], end: [2.5, 2] },
    { start: [2.5, 2], end: [-2.5, 2], openings: [{ kind: 'door', position: 1 }] },
    { start: [-2.5, 2], end: [-2.5, -2] },
  ],
}

test('the assistant builds a room in the editor, checks it, and its work can be changed and undone by hand', async ({ app }) => {
  const sent: Sent[] = []
  const reply = (call: number) => {
    if (call === 0) return turn({ type: 'text', text: 'Building it.' }, tool('a', 'add_walls', ROOM), tool('b', 'add_furniture', { kind: 'sofa', position: [0, -1.4], width: 1.95, depth: 0.5, height: 0.41 }))
    if (call === 1) return turn(tool('c', 'look', {}))
    if (call === 2) return say('Built a **5 x 4 m** room with a sofa.')
    if (call === 3) return turn(tool('d', 'get_scene', {}))
    if (call === 4) {
      // Move the right wall, using the id the scene listing gave: the wall that runs (2.5, -2) to (2.5, 2).
      const id = /wall (\w{6}): \(2\.5, -2\) to \(2\.5, 2\)/.exec(results(sent[4])[0].content as string)![1]
      return turn(tool('e', 'move_wall', { id, dx: 1 }), tool('f', 'paint_walls', { color: '#336699' }))
    }
    return say('Moved and painted.')
  }
  await app.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: reply(sent.length - 1) })
  })

  await app.getByRole('button', { name: 'Assistant' }).click()
  const message = app.getByLabel('Message to the assistant')
  await message.fill('a 5 x 4 m room with a sofa')
  await message.press('Enter')
  // Bold is shown as bold, not as asterisks.
  // Several rounds with the model and a picture of the 3D view: slow where the 3D is drawn in software.
  await expect(app.getByText('Built a 5 x 4 m room with a sofa.')).toBeVisible({ timeout: 30_000 })
  await expect(app.locator('.assistant strong')).toHaveText('5 x 4 m')

  // The server was asked for the editor's set-up, and the tools ran on the real model.
  expect(sent[0].app).toBe('editor')
  const [walls, sofa] = results(sent[1])
  expect(walls.content).toContain('Added 4 walls')
  expect(walls.content).toContain('Added 1 opening.')
  expect(sofa.content).toContain('1.95 wide x 0.5 deep x 0.41 high')
  // The editor recognises the closed walls as a room, and lists the pieces in its own panels.
  await expect(app.getByTestId('rooms')).toContainText('Room 1')
  await expect(app.getByTestId('rooms')).toContainText('m²')
  // `look` gave the model a real picture of the 3D view.
  const picture = (results(sent[2])[0].content as { type: string; source?: { data: string } }[])[0]
  expect(picture.type).toBe('image')
  expect(picture.source!.data.length).toBeGreaterThan(3000)

  // A second message: the scene listing gives ids, and a wall moves with the walls joined to it.
  await message.fill('make the room a metre wider and paint the walls blue')
  await message.press('Enter')
  await expect(app.getByText('Moved and painted.')).toBeVisible({ timeout: 30_000 })
  expect(results(sent[4])[0].content).toContain('- room 1:')
  expect(results(sent[5])[0].content).toContain('2 joined walls stretched with it')
  expect(results(sent[5])[1].content).toContain('Painted 4 walls')
  await expect(app.getByTestId('rooms')).toContainText('Room 1') // still one closed room
  await expect(app.getByTestId('rooms')).not.toContainText('Room 2')

  // The assistant's work is undone like any edit made by hand.
  const undo = app.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeEnabled()
  for (let i = 0; i < 6 && (await undo.isEnabled()); i++) await undo.click()
  await expect(undo).toBeDisabled()
  await expect(app.getByTestId('rooms')).toHaveCount(0) // no walls, so no rooms panel at all
})

// The plain test, not the one that fails on page errors: the browser logs the refused request, as it should.
plain('the assistant explains a server that is not set up, and keeps what was typed', async ({ page: app }) => {
  await app.route('**/agent', (route) => route.fulfill({ status: 500, json: { error: 'The server is not configured for Claude.' } }))
  await app.goto('/')
  await app.getByRole('button', { name: 'Assistant' }).click()
  await app.getByLabel('Message to the assistant').fill('hello')
  await app.getByRole('button', { name: 'Send' }).click()
  await expect(app.getByRole('alert')).toContainText('The server is not configured for Claude')
  await expect(app.getByLabel('Message to the assistant')).toHaveValue('hello')
  // It closes out of the way again.
  await app.getByRole('button', { name: 'Close the assistant' }).click()
  await expect(app.getByRole('button', { name: 'Assistant' })).toBeVisible()
})

test('the assistant stands inside a room, and renders a clean picture of the model without the editor\'s grid', async ({ app }) => {
  const sent: Sent[] = []
  const script = [
    turn(tool('a', 'add_walls', ROOM), tool('b', 'add_furniture', { kind: 'sofa', position: [0, -1.4] })),
    turn(tool('c', 'set_view', { mode: 'inside', position: [9, 9], look_at: [0, 0] })), // outside: refused
    turn(tool('d', 'set_view', { mode: 'inside', position: [1.8, 1.4], look_at: [-0.5, -1.4] })),
    turn(tool('e', 'look', {})),
    turn(tool('f', 'set_view', { mode: 'overview' })),
    turn(tool('g', 'render_photoreal', { style: 'oak floor, a grey fabric sofa' })),
    say('Rendered.'),
  ]
  await app.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: script[sent.length - 1] })
  })
  let rendered: { prompt: string; images: string[] } | undefined
  await app.route('**/render', async (route) => {
    rendered = route.request().postDataJSON()
    await route.fulfill({ json: { images: [{ url: 'https://fal.test/out.png' }] } })
  })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  await app.route('https://fal.test/out.png', (route) => route.fulfill({ body: png, contentType: 'image/png', headers: { 'Access-Control-Allow-Origin': '*' } }))

  await app.getByRole('button', { name: 'Assistant' }).click()
  await app.getByLabel('Message to the assistant').fill('show me the room from inside, then render the model')
  await app.getByLabel('Message to the assistant').press('Enter')
  await expect(app.getByText('Rendered.')).toBeVisible({ timeout: 30_000 })

  expect(results(sent[2])[0]).toMatchObject({ is_error: true, content: expect.stringContaining('is not inside a room') })
  expect(results(sent[3])[0].content).toContain('Standing in room 1 at (1.8, 1.4), at eye height')
  // From inside, the picture is of walls, floor and ceiling: not the editor's dark surroundings.
  const brightness = (data: string, x: number, y: number) =>
    app.evaluate(async ([b64, fx, fy]) => {
      const img = new Image()
      img.src = `data:image/jpeg;base64,${b64}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0)
      const [r, gr, b] = g.getImageData(Math.floor(img.width * (fx as number)), Math.floor(img.height * (fy as number)), 1, 1).data
      return (r + gr + b) / 3
    }, [data, x, y] as const)
  const inside = (results(sent[4])[0].content as { source: { data: string } }[])[0].source.data
  expect(await brightness(inside, 0.5, 0.06), 'a ceiling overhead').toBeGreaterThan(90)

  // Back outside for the render: walls cut low, and the picture sent to fal has a pale background and no grid.
  expect(results(sent[5])[0].content).toContain('walls cut low')
  await expect(app.getByRole('button', { name: 'Cutaway' })).toHaveAttribute('aria-pressed', 'true')
  expect(rendered!.prompt).toBe('oak floor, a grey fabric sofa')
  const clean = rendered!.images[0].split(',')[1]
  for (const [x, y] of [[0.03, 0.03], [0.97, 0.03], [0.03, 0.97], [0.97, 0.97]]) expect(await brightness(clean, x, y), 'a pale background in every corner').toBeGreaterThan(200)
  // The editor itself keeps its dark background and grid.
  const editor = (await app.locator('canvas').boundingBox())!
  expect((await colourAt(app, { x: editor.x + 20, y: editor.y + editor.height - 20 }))[0]).toBeLessThan(90)
  // The render is shown in the panel, and enlarges on a click.
  await app.getByRole('button', { name: 'Enlarge: Photoreal render of the view' }).click()
  await expect(app.getByRole('dialog', { name: 'Picture, enlarged' })).toBeVisible()
})

test('the assistant traces a plan, the user leaves a wall out in the review, and it is built', async ({ app }) => {
  // fixtures/plan.png: outer walls through 40..960 x 40..760 px. Traced roughly, in pixels of the picture, with a
  // fifth wall where the plan draws none.
  const TRACE = { photo: 1, walls: [[35, 50, 965, 50], [45, 45, 45, 760], [35, 745, 960, 745], [955, 40, 955, 765], [700, 150, 900, 150]], overall_width_m: 9.2 }
  const sent: Sent[] = []
  const reply = (call: number) => {
    if (call === 0) return turn(tool('a', 'read_floor_plan', { photo: 1 }))
    if (call === 1) return turn(tool('b', 'trace_plan', TRACE))
    if (call === 2) return say('Traced the walls. Click the picture to leave any out, then say build.')
    if (call === 3) return turn(tool('c', 'build_plan', { photo: 1 }))
    // The fifth wall has no line under it, so the build is refused until that is answered for.
    if (call === 4) return turn(tool('d', 'build_plan', { photo: 1, as_drawn: Array.from({ length: 30 }, (_, i) => ({ point: i + 1, why: 'not a wall' })) }))
    return say('Built.')
  }
  await app.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: reply(sent.length - 1) })
  })

  await app.getByRole('button', { name: 'Assistant' }).click()
  await app.getByTestId('assistant-photo').setInputFiles('e2e/fixtures/plan.png')
  await expect(app.getByAltText('Attached photo 1')).toBeVisible()
  const message = app.getByLabel('Message to the assistant')
  await message.fill('build this plan')
  await message.press('Enter')
  await expect(app.getByText('then say build')).toBeVisible({ timeout: 30_000 })
  // The first look gave candidate walls in pixels. The trace was moved onto the drawn walls and scaled.
  expect(JSON.stringify(results(sent[1])[0].content)).toContain('1: [')
  const traced = JSON.stringify(results(sent[2])[0].content)
  // The inner walls were not traced. They are drawn solid, so they were added.
  expect(traced).toContain('Found 8 walls')
  expect(traced).toContain('Walls 6 to 8 are not yours')
  expect(traced).toContain('the plan draws no line under your wall 5')
  expect(traced).toContain('9.2 m')
  expect(traced).not.toContain('Not as traced')

  // The picture opens the review. A click leaves a wall out, a second click puts it back.
  await app.getByRole('button', { name: 'Review the walls found' }).click()
  const review = app.getByRole('dialog', { name: 'Review the walls found' })
  await expect(review.getByRole('button', { name: /^Wall \d+$/ })).toHaveCount(8)
  await review.getByRole('button', { name: 'Wall 1', exact: true }).click()
  await review.getByRole('button', { name: 'Wall 2', exact: true }).click()
  await review.getByRole('button', { name: 'Wall 2', exact: true }).click()
  await expect(review).toContainText('1 left out')
  await review.getByRole('button', { name: 'Done' }).click()
  await expect(app.getByText('1 left out')).toBeVisible()

  await message.fill('build')
  await message.press('Enter')
  await expect(app.getByText('Built.')).toBeVisible({ timeout: 30_000 })
  expect(results(sent[4])[0]).toMatchObject({ is_error: true, content: expect.stringContaining('no answer') })
  const built = results(sent[5])[0].content as string
  expect(built).toContain('Added 7 walls')
  expect(built).toContain('The user chose to leave out wall 1.')
  // The drawing sits under the model, at the scale the walls were built with.
  await expect(app.getByTestId('plan-size')).toBeVisible()
})

test('a photo is pinned to the room it shows by clicking that room', async ({ app }) => {
  const sent: Sent[] = []
  const reply = (call: number) => {
    if (call === 0) {
      return turn(
        tool('a', 'set_room_finish', { room: 1, part: 'floor', photo: 1, tile_size: 0.3 }),
        tool('b', 'paint_walls', { room: 1, color: '#c8d4b8' }),
        tool('c', 'set_room_finish', { room: 1, part: 'ceiling', color: '#f5f2ea' }),
        tool('d', 'set_view', { mode: 'inside', position: [-2, -1], look_at: [0, 0] }),
        tool('e', 'look', {}),
      )
    }
    return say('Matched the room: floor photo, wall colour, plain ceiling. Guessed none.')
  }
  await app.route('**/agent', async (route) => {
    sent.push(route.request().postDataJSON())
    await route.fulfill({ json: reply(sent.length - 1) })
  })
  await app.getByRole('button', { name: 'Assistant' }).click()
  await app.getByTestId('assistant-photo').setInputFiles('e2e/fixtures/green-tile.png')
  await expect(app.getByAltText('Attached photo 1')).toBeVisible()
  // With no room in the model there is nothing to pin a photo to.
  await expect(app.getByRole('button', { name: 'Pin' })).toHaveCount(0)

  await drawRoom(app)
  const at = await topView(app)
  await app.getByRole('button', { name: 'Pin' }).click()
  await expect(app.getByText('Click the floor of the room photo 1 shows.')).toBeVisible()
  await click(app, at(-2, -1))
  await expect(app.getByRole('button', { name: 'Pinned' })).toBeVisible()

  const message = app.getByLabel('Message to the assistant')
  await message.fill('match this room to the photo')
  await message.press('Enter')
  await expect(app.getByText(/Matched the room/)).toBeVisible({ timeout: 30_000 })
  expect(JSON.stringify(sent[0].messages[0].content)).toContain('Photo 1, taken in room 1:')
  const [floor, walls, ceiling, view, look] = results(sent[1])
  expect(floor.content).toContain('photo')
  expect(walls.content).toContain('Painted 4 walls')
  expect(ceiling.content).toContain('ceiling is now #f5f2ea')
  expect(view.content).toContain('Standing in room')
  expect((look.content as { type: string }[])[0].type).toBe('image')

  // Leave walk mode so Top selection works cleanly.
  await app.keyboard.press('Escape')
  await setView(app, 'Top')
  const atTop = await topView(app)
  await click(app, atTop(-2, -1))
  await expect(app.getByTestId('material-floor').getByTestId('material-name')).toHaveText(/Photo/)
  await expect(app.getByTestId('material-ceiling').getByLabel('Color')).toHaveValue('#f5f2ea')
})