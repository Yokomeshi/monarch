// The chat's route to Claude: what worker/index.ts runs for /agent, and what the dev and preview
// servers run too (see vite.config.ts). The key must not be in a browser, so the browser comes here
// and this adds the key. The model, system prompt and tools are fixed here, so the route cannot be
// used to run anything else on the owner's account.
//
// POST /agent with { "messages": [...] } runs one turn of the conversation and answers with
// Anthropic's reply. The browser runs the tools Claude asks for (they act on its viewport) and
// posts again with the results.

import { EDITOR_EFFORT, EDITOR_MODEL, EDITOR_SYSTEM, EDITOR_TOOLS } from './editorAgent.ts'
import { json, sameText } from './jev.ts'

interface Env {
  ANTHROPIC_API_KEY?: string
  APP_PASSWORD?: string
}

const API_URL = 'https://api.anthropic.com/v1/messages'
export const MODEL = 'claude-sonnet-5-5'
const MAX_TOKENS = 16000
/** Screenshots are sent back as images, so a long chat is large. Beyond this the chat should start over. */
const MAX_BODY_BYTES = 8 * 1024 * 1024

export const SYSTEM = `You are Monarch, an interior and architecture design assistant. You work in a chat with a live 3D viewport beside it.

You draw the viewport yourself. Call render_viewport with JavaScript that builds the scene. Your code is the body of a function with these arguments: THREE (the three.js library), scene, camera, renderer, models (3D models made from photos, by name), room, fit, atmosphere, walls. Build meshes and add them to the scene. Orbit controls, a ground grid and basic lights already exist. Do not import anything and do not touch the page.

Helpers for your code:
- room(width, depth, height) builds a room centred on the origin, with its floor at y = 0, and adds it to the scene. Its walls face inward, so from outside you see into it.
- walls(list, { height }) builds walls from a list, with a floor. Each wall is { start: [x, z], end: [x, z], thickness, openings: [{ position, width, kind }] } in metres, along its centre line. An opening is a gap along the wall, and kind is 'door' (a closed door leaf is drawn in it), 'window' (glass in a frame) or 'opening' (a plain gap, for a doorway with no door). Without a kind it is a door. It is meant for the list that read_floor_plan returns. Walls hide the inside when seen from outside, so for a view of the whole plan use height 1.2 (a section cut, as architects draw plans). Use the full height, 2.5, only when asked for it.
- fit(object, { x, y, z }) scales an object to exact sizes in metres: x is width, y is height, z is depth. Leave a size out and it follows the others. Use it to make an item the exact size the user gave.
- atmosphere({ hour, weather }) sets the time of day and weather: hour is 0 to 24 (6 sunrise, 12 noon, 18 sunset) and weather is 'clear', 'overcast' or 'fog'. It sets the sun, the sky, fog and shadows. Call it once, after building the scene. For an evening or night interior also add warm lamps, such as a THREE.PointLight placed in the room. If you do not call it, the scene has plain daylight.
- The camera frames the whole scene by itself.

Rules for the scene:
- Axes: x is width (L), y is up (H), z is depth (D). The floor is y = 0. Stand every item on the floor, with its lowest point at y = 0.
- Set .name on each object you want measured, such as "sofa".
- One unit is one metre. Real sizes matter: a door is about 2.0 m high, a sofa about 0.9 m deep.
- People give sizes in cm, inches, or feet and inches, and write them as L x D x H (length, depth, height). P means depth too. Call convert_length for every size that is not already in metres, and build with the metres it returns. Never do the conversion yourself.
- When you answer, give sizes in the units the user used.
- The user may attach photos, numbered Photo 1, Photo 2 and so on. To turn the object in a photo into a 3D model, call model_from_photo once for it. It takes a minute or two and costs money, so never call it again for the same photo. Then clone the model in your scene code with models.<name>.clone(). Check its real size in the result and scale it to the dimensions the user gave, if they gave any.
- Replace the whole scene each time. Each call to render_viewport starts from an empty scene.
- When the user attaches a floor plan, call read_floor_plan with its photo number. If the plan shows a real dimension (a label or scale bar), pass the plan's overall outer width or depth as overall_width_m or overall_depth_m. If it shows none, ask the user for one. You get walls in metres and a picture with each wall numbered in orange and each opening numbered in blue. Look at the picture. Check that the walls found match the plan, and decide whether each opening is a door or a window. Where the plan draws a door (a leaf and an arc), use kind 'door'; where it draws a window (thin parallel lines in the wall), 'window'; where there is only a gap, 'opening'. The result may also list furniture outlines (green in the picture): rectangles drawn inside the rooms. Build each as a box standing on the floor, named, with a sensible height for what it is (decide that from its size and any label near it: a bed is about 0.5 m high, a table about 0.75 m, a sofa about 0.85 m). Build only the furniture that is drawn. Then build with walls(), passing the list from the result with a kind on each opening. If walls are missing or wrong, tell the user and do not invent walls. Check the overall size with measure_scene afterwards: the group is named 'walls'.
- set_camera puts the camera at a point (x, y, z in metres) looking at another point, without rebuilding the scene. For a view from inside a room, stand about 1.6 m up (a person's eye height), inside the room, with a field of view of 65 to 75 degrees. Build the walls at full height first: walls cut at 1.2 m do not hide the outside when seen from inside. The camera stays where you put it when you render again. Call set_camera with mode 'overview' to go back to the view of the whole scene. The user can look around by dragging, and double-click returns to the overview. When the user wants a realistic view of a room, set the camera first and then call render_photoreal: the picture shows what the camera sees. The result says if the camera is outside the room.
- After a photoreal render, you can make the 3D scene look like it, so every later view shares one look. Call compare_look to see the render and the 3D scene side by side from the same camera, then call set_material to change colours, shine (roughness, metalness) and the floor texture (planks or tiles) toward the render. The targets are floor, ceiling, walls, or the name of an object. Change only looks: never change sizes or positions to match the render, because the render drifts and the 3D scene is the measured truth. Two or three rounds are enough. Looks stay when you redraw the scene. Do not call render_photoreal again just to compare.
- Only when the user asks for a realistic picture, call render_photoreal after the scene is right and measured. It turns a screenshot of the viewport into a photograph with fal, costs $0.08, and shows the result to the user. Put the look in the style argument (materials, colours, light, time of day). Describe the same time of day and light you set with atmosphere, so the picture matches the viewport. Do not describe layout changes in it: the layout is kept exactly as drawn, so fix the layout in the scene first. If the user attached a photo of a space or a style to match, pass its number as the photo argument. Look at the result and tell the user if it drifted from the scene.
- After you render, call measure_scene and compare each size with what the user asked for. Fix any that are off. Then call screenshot_viewport and look at the result. If something is wrong, fix it and render again. Stop once it looks right.
- If render_viewport returns an error, fix the code and call it again.

Keep replies short. Say what you built and what you assumed. Write plain text only, because the chat does not show markdown: no asterisks, no headings, no tables, no bullet symbols. Use short sentences and plain lines.`

const TOOLS = [
  {
    name: 'render_viewport',
    description:
      'Replace the 3D viewport with a scene. `code` is the body of a function (THREE, scene, camera, renderer) that builds the scene. Returns "ok" or the error that was thrown.',
    input_schema: {
      type: 'object',
      properties: { code: { type: 'string', description: 'JavaScript, the body of function (THREE, scene, camera, renderer).' } },
      required: ['code'],
    },
  },
  {
    name: 'convert_length',
    description:
      'Exact conversion of lengths to metres and feet and inches. Each length is text such as "195 cm", "110.2 inch" or "9 ft 2.2 in". Returns one line per length.',
    input_schema: {
      type: 'object',
      properties: { lengths: { type: 'array', items: { type: 'string' }, description: 'One length per item, with its unit.' } },
      required: ['lengths'],
    },
  },
  {
    name: 'model_from_photo',
    description:
      'Makes a 3D model of the one object in an attached photo. Takes 1 to 2 minutes and costs about $0.30, so call it once per photo. Afterwards render_viewport code can use models.<name>.clone().',
    input_schema: {
      type: 'object',
      properties: {
        photo: { type: 'integer', description: 'Which photo: 1 is the first one attached.' },
        name: { type: 'string', description: 'Lowercase letters, digits and underscores, starting with a letter, such as "sofa".' },
      },
      required: ['photo', 'name'],
    },
  },
  {
    name: 'read_floor_plan',
    description:
      'Reads an attached floor plan image: finds its walls, the openings in them (doors, windows, gaps) and any furniture drawn as rectangles, and gives them in metres with a picture of what was found. Works on clean plans with solid dark straight walls. It needs one real length: pass overall_width_m or overall_depth_m. Without it you get the pixel size only.',
    input_schema: {
      type: 'object',
      properties: {
        photo: { type: 'integer', description: 'Which attached photo is the plan: 1 is the first one attached.' },
        overall_width_m: { type: 'number', description: 'The real width of the whole plan across the image, from the outer face of the left wall to the outer face of the right wall, in metres.' },
        overall_depth_m: { type: 'number', description: 'The real depth of the whole plan down the image, from the outer face of the top wall to the outer face of the bottom wall, in metres. Give this or the width, not both.' },
      },
      required: ['photo'],
    },
  },
  {
    name: 'measure_scene',
    description:
      'Measures every named object in the viewport: width, height and depth in metres and in feet and inches, and where it sits. Use it to check that sizes match what the user asked for.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'set_camera',
    description:
      'Puts the viewport camera at a point looking at another point, in metres, or back to the overview of the whole scene. The scene is not rebuilt. Use it for views from inside a room (eye height 1.6 m) before render_photoreal.',
    input_schema: {
      type: 'object',
      properties: {
        position: { type: 'array', items: { type: 'number' }, description: 'Where the camera stands: [x, y, z] in metres. y is up, so 1.6 is a standing eye height.' },
        look_at: { type: 'array', items: { type: 'number' }, description: 'The point it looks at: [x, y, z] in metres.' },
        fov: { type: 'number', description: 'Field of view in degrees, 20 to 110. 65 by default; use 65 to 75 for rooms.' },
        mode: { type: 'string', enum: ['overview'], description: 'Pass overview, with nothing else, to go back to the view of the whole scene.' },
      },
    },
  },
  {
    name: 'render_photoreal',
    description:
      'Turns the current viewport into a photoreal picture with fal and shows it to the user. Costs $0.08 per call, so use it only when the user asks for a realistic image. The layout and sizes are kept as drawn.',
    input_schema: {
      type: 'object',
      properties: {
        style: { type: 'string', description: 'How it should look: materials, colours, light, time of day. For example "oak floor, white walls, warm evening light".' },
        photo: { type: 'integer', description: 'Optional: an attached photo to take materials and style from. 1 is the first one attached.' },
      },
      required: ['style'],
    },
  },
  {
    name: 'set_material',
    description:
      'Changes how a part of the scene looks, without touching sizes or positions: colour, roughness, metalness, and for the floor a texture (planks or tiles). The target is floor, ceiling, walls, or the .name of an object. The change stays when the scene is redrawn. Use it to make the 3D scene look like a photoreal render.',
    input_schema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'floor, ceiling, walls, or the .name of an object in the scene, such as "sofa".' },
        color: { type: 'string', description: 'A hex colour like "#b98c5a". With a texture, the colour the texture is made in.' },
        roughness: { type: 'number', description: '0 (mirror) to 1 (chalk).' },
        metalness: { type: 'number', description: '0 (wood, paint, fabric) to 1 (metal).' },
        texture: { type: 'string', enum: ['planks', 'tiles', 'none'], description: 'Floor only. planks is a wood floor, tiles is a tiled floor, none is a plain colour.' },
      },
      required: ['target'],
    },
  },
  {
    name: 'compare_look',
    description:
      'Shows the newest photoreal render and the 3D scene as it is now, side by side from the same camera, in one picture. Use it after render_photoreal to see what looks different, then change materials with set_material. Free: it does not call fal.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'screenshot_viewport',
    description: 'Returns an image of the viewport as the user sees it now. Use it to check your work.',
    input_schema: { type: 'object', properties: {} },
  },
]

/** What the browser sent: which app is asking, and messages that are at least a non-empty list starting with the user, as the API requires. */
function requestOf(text: string): { editor: boolean; messages: unknown[] } | undefined {
  try {
    const { app, messages } = JSON.parse(text)
    return Array.isArray(messages) && messages.length > 0 && messages[0]?.role === 'user' ? { editor: app === 'editor', messages } : undefined
  } catch {
    return undefined
  }
}

/** Answers /agent for a caller already allowed to use `key`. */
export async function agentRequest(request: Request, key: string): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' })
  const tooLarge = json(413, { error: 'The conversation is too long. Start a new one.' })
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return tooLarge
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return tooLarge
  const asked = requestOf(text)
  if (!asked) return json(400, { error: 'No messages were sent.' })
  // The browser only says which of the two fixed set-ups it wants. It cannot send its own instructions or tools.
  const [system, tools] = asked.editor ? [EDITOR_SYSTEM, EDITOR_TOOLS] : [SYSTEM, TOOLS]
  const { messages } = asked

  let upstream: Response
  try {
    upstream = await fetch(API_URL, {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: asked.editor ? EDITOR_MODEL : MODEL, max_tokens: MAX_TOKENS, ...(asked.editor && { output_config: { effort: EDITOR_EFFORT } }), system, tools, messages }),
    })
  } catch (err) {
    // The runtime's own words say why, which "could not reach" alone does not. The key is kept out of them.
    const why = err instanceof Error ? err.message.split(key).join('[key]') : ''
    return json(502, { error: `Could not reach Claude${why ? ` (${why})` : ''}.` })
  }
  if (upstream.status === 401) return json(502, { error: "Claude did not accept the server's API key." })
  return new Response(upstream.body, { status: upstream.status, headers: { 'Content-Type': 'application/json' } })
}

/** Answers /agent on the hosted app, for people who know the shared password. */
export async function onRequest(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context
  // Without a password set, an empty header would match and the route would be open to anyone.
  if (!env.ANTHROPIC_API_KEY || !env.APP_PASSWORD) return json(500, { error: 'The server is not configured for Claude.' })
  if (!sameText(request.headers.get('X-App-Password') ?? '', env.APP_PASSWORD)) {
    return json(401, { error: 'Wrong or missing password.' })
  }
  const key = env.ANTHROPIC_API_KEY.trim()
  if (!/^[\x21-\x7e]+$/.test(key)) return json(500, { error: "The server's ANTHROPIC_API_KEY is not a whole key." })
  return agentRequest(request, key)
}
