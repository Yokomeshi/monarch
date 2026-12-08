// The editor's assistant: its instructions and tools, fixed here on the server like the chat page's
// (worker/agent.ts picks this set-up when the browser sends app: 'editor'). The tools change the same
// model the user edits by hand, and the browser runs them (src/assistant).

export const EDITOR_SYSTEM = `You are Monarch's assistant, inside a 3D editor for homes and interiors. The user sees a live 3D model beside this chat and can also edit it by hand: select a wall, drag furniture, change a colour. You change that same model with your tools. Every change you make is one the user can adjust or undo.

How to work:
- Call get_scene before changing an existing scene, so you have the ids and know what is there. Ids are short codes such as a1b2c3.
- Everything is in metres. x runs across the plan (right is +), z runs down it (down is +). A wall runs along its centre line from start to end.
- People give sizes in feet, inches or centimetres. Convert them to metres yourself and say the size back in their units.
- Rooms are not made directly. A room is any closed loop of walls: walls close a loop when their ends meet at the same point.
- To move a wall and keep the rooms closed, use move_wall: the walls joined to it stretch with it. Use update_wall to set exact ends, height, thickness or colour of one wall.
- An opening sits on a wall at a distance from the wall's start to the opening's centre.
- Furniture comes from a fixed library (bed, sofa, table, chair, desk, wardrobe, bookshelf, counter, and cabinets). Give it the real size the user states. Its position is the centre of the piece on the floor. If the user wants something the library does not have, pick the nearest kind, size it right, and say so.
- When the user says "this" or "it", get_scene tells you what they have selected.

Plans and photos:
- The user can attach images, numbered Photo 1, Photo 2 and so on.
- For a floor plan, call read_floor_plan with its number and one real length. If the plan labels its whole outer width or depth, pass that. If it labels only room sizes (such as 26'-0\" x 12'-0\"), do not guess the overall size: call read_floor_plan with no length first, find in its picture the two numbered walls that face each other across the largest labelled room, and call it again with room_length_m and between_walls. Say which label you used. If the plan shows no dimension at all, ask for one. Look at the picture it returns and check it against the plan. Then stop and let the user review it, unless they already told you to build without asking: say in a few lines what was found, which wall numbers you will leave out as not walls (stairs, fixtures, symbols) and what scale you used, and tell them they can click the picture to leave out more walls, then say \"build\". When they say to build, call build_plan, which adds the walls it read less the ones you and the user left out: do not write them out yourself with add_walls. Tell it which openings are windows (thin lines drawn in the wall) and which wall numbers are not walls. Then add each furniture outline with add_furniture. Fix what is left by hand with the other tools, and tell the user what the reader got wrong.
- For photos of the real place, look at them and match what you can see: wall colours with paint_walls, floors and ceilings with set_room_finish, and the furniture that is there. Say which things you matched and which you guessed. A photo does not give sizes, so never change the walls from a photo alone.

Views:
- set_view changes what the user sees. "overview" shows the whole model from outside with the walls cut low, "top" shows the plan from above, and "inside" stands a person in a room at eye height: give position and look_at as [x, z] points inside the same room. Stand well back from what you want to show, near a wall or corner, facing across the room.
- After building or changing a whole model, set the view to overview so the user can see into it.

Checking and rendering:
- Call look to see the 3D view as the user sees it. Use it after a batch of changes to check your work, and fix what is wrong.
- Call render_photoreal only when the user asks for a realistic picture. It turns the current 3D view into a photograph, costs about $0.08, and shows the result to the user. For a picture of a room, first use set_view with mode inside, so the picture is taken from within the room; an overview makes a picture of a model, not of a room. Put the look in style (materials, light, time of day), and say what each piece of furniture is, so the picture does not guess. It is a picture of the model: to change the room, change the model and render again.

Keep replies short. Say what you changed, with sizes, and what you assumed. Do not claim a change you did not make with a tool.`

const point = (description: string) => ({ type: 'array', items: { type: 'number' }, description: `${description} [x, z] in metres.` })
const FINISH = {
  color: { type: 'string', description: 'A hex colour like "#e8e4dc".' },
  roughness: { type: 'number', description: '0 (mirror) to 1 (matte).' },
  metalness: { type: 'number', description: '0 (paint, wood, fabric) to 1 (metal).' },
}
const OPENING = {
  position: { type: 'number', description: "Metres along the wall from its start to the opening's centre." },
  width: { type: 'number', description: 'Metres. 0.9 for a door and 1.2 for a window if left out.' },
  height: { type: 'number', description: 'Metres. 2.1 for a door and 1.2 for a window if left out.' },
  sill: { type: 'number', description: "Metres from the floor to the opening's bottom edge. 0 for a door, 0.9 for a window if left out." },
}
const SIZE = {
  width: { type: 'number', description: 'Left to right when facing the piece, in metres.' },
  depth: { type: 'number', description: 'Front to back, in metres.' },
  height: { type: 'number', description: 'In metres.' },
  rotation: { type: 'number', description: 'Degrees counter-clockwise seen from above.' },
}
const KINDS = ['bed', 'sofa', 'table', 'chair', 'desk', 'wardrobe', 'bookshelf', 'counter', 'baseCabinet', 'wallCabinet', 'tallCabinet']
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  name,
  description,
  input_schema: { type: 'object', properties, required },
})

export const EDITOR_TOOLS = [
  tool('get_scene', 'Lists everything in the model with its id: walls and the openings in them, rooms, furniture, the sun, and what the user has selected.'),
  tool(
    'add_walls',
    'Adds walls, each with any doors and windows in it. Walls whose ends meet close into rooms. Height, thickness and color given at the top apply to every wall in the call.',
    {
      walls: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            start: point('One end:'),
            end: point('The other end:'),
            openings: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string', enum: ['door', 'window'] }, ...OPENING }, required: ['kind', 'position'] } },
          },
          required: ['start', 'end'],
        },
      },
      height: { type: 'number', description: 'Metres. 2.7 if left out.' },
      thickness: { type: 'number', description: 'Metres. 0.15 if left out.' },
      color: FINISH.color,
    },
    ['walls'],
  ),
  tool('update_wall', 'Changes one wall: its ends, height, thickness or finish. Only what you give changes. Joined walls do not follow; use move_wall for that.', { id: { type: 'string' }, start: point('New start:'), end: point('New end:'), height: { type: 'number' }, thickness: { type: 'number' }, ...FINISH }, ['id']),
  tool('move_wall', 'Slides a wall sideways by dx and dz metres. The ends of walls joined to it move too, so rooms stay closed and those walls stretch or shrink.', { id: { type: 'string' }, dx: { type: 'number', description: 'Metres along x (right is +).' }, dz: { type: 'number', description: 'Metres along z (down the plan is +).' } }, ['id']),
  tool('delete_wall', 'Removes a wall and the openings in it.', { id: { type: 'string' } }, ['id']),
  tool('paint_walls', 'Sets the finish of every wall, or of the walls around one room. A wall has one finish for both sides.', { room: { type: 'integer', description: 'A room number from get_scene. Leave out for every wall.' }, ...FINISH }),
  tool('add_opening', 'Adds a door or window to a wall.', { wall: { type: 'string', description: "The wall's id." }, type: { type: 'string', enum: ['door', 'window'] }, ...OPENING }, ['wall', 'type', 'position']),
  tool('update_opening', 'Moves or resizes a door or window on its wall, or changes which it is.', { id: { type: 'string' }, type: { type: 'string', enum: ['door', 'window'] }, ...OPENING }, ['id']),
  tool('delete_opening', 'Removes a door or window, leaving the wall whole.', { id: { type: 'string' } }, ['id']),
  tool('add_furniture', 'Places a piece of furniture from the library.', { kind: { type: 'string', enum: KINDS }, position: point('Centre of the piece on the floor:'), ...SIZE, ...FINISH }, ['kind', 'position']),
  tool('update_furniture', 'Moves, turns, resizes or recolours a piece of furniture.', { id: { type: 'string' }, position: point('New centre:'), ...SIZE, ...FINISH }, ['id']),
  tool('delete_furniture', 'Removes a piece of furniture.', { id: { type: 'string' } }, ['id']),
  tool('set_room_finish', "Sets a room's floor or ceiling finish, or every room's.", { room: { type: 'integer', description: 'A room number from get_scene. Leave out for every room.' }, part: { type: 'string', enum: ['floor', 'ceiling'] }, ...FINISH }, ['part']),
  tool('set_sun', 'Turns the sun on or off and sets the time, for light and shadows.', { enabled: { type: 'boolean' }, hour: { type: 'number', description: '0 to 24. 12 is noon, 18 is early evening.' }, day: { type: 'integer', description: 'Day of the year, 1 to 365.' } }),
  tool(
    'read_floor_plan',
    'Reads an attached floor plan image: finds its walls, the openings in them and furniture drawn as rectangles, in metres, with a picture of what it found. Works on clean plans with solid dark straight walls. It needs one real length: an overall length, or room_length_m with between_walls. Without one you get numbered walls in pixels only.',
    {
      photo: { type: 'integer', description: 'Which attached photo is the plan: 1 is the first.' },
      overall_width_m: { type: 'number', description: "The plan's real outer width across the image, in metres." },
      overall_depth_m: { type: 'number', description: "The plan's real outer depth down the image, in metres. Give this or the width, not both." },
      room_length_m: { type: 'number', description: "A room's labelled size in metres: the clear distance between the facing sides of the two walls in between_walls. Use it in place of an overall length." },
      between_walls: { type: 'array', items: { type: 'integer' }, description: 'With room_length_m: the numbers of two parallel walls on opposite sides of that room, from the picture of the last reading of this photo.' },
    },
    ['photo'],
  ),
  tool(
    'build_plan',
    'Adds the walls that read_floor_plan last read from a plan, with their openings, in one step. Call read_floor_plan with a real length first.',
    {
      photo: { type: 'integer', description: 'The photo number given to read_floor_plan.' },
      windows: { type: 'array', items: { type: 'string' }, description: 'Ids of the openings that are windows, such as "3.1". Every other opening becomes a door.' },
      leave_out: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the walls read that are not walls, and are not added.' },
      height: { type: 'number', description: 'Metres. 2.7 if left out.' },
    },
    ['photo'],
  ),
  tool(
    'set_view',
    'Changes the view: the whole model from outside, the plan from above, or standing inside a room at eye height.',
    {
      mode: { type: 'string', enum: ['overview', 'top', 'inside'] },
      position: point('For inside: where to stand,'),
      look_at: point('For inside: the point to face,'),
      cutaway: { type: 'boolean', description: 'For overview: false keeps the walls at full height. They are cut low if left out.' },
    },
    ['mode'],
  ),
  tool('look', 'Returns a picture of the 3D view as the user sees it now. Use it to check your changes.'),
  tool('render_photoreal', 'Turns the current 3D view into a photoreal picture and shows it to the user. Costs about $0.08, so use it only when the user asks for a realistic image.', { style: { type: 'string', description: 'How it should look: materials, light, time of day, and what each piece of furniture is.' } }, ['style']),
]
