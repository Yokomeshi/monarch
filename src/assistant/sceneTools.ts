// What the assistant can do to the model: the same walls, openings, furniture and finishes the
// editor's own tools change, so anything it does can be adjusted by hand afterwards, and undone.
// Each tool checks its input and answers in text. A refusal is thrown, with what to do about it.

import { useStore } from '../store'
import type { Material, RoomMaterials } from '../model/materials'
import { pointInPolygon } from '../model/lights'
import { LIBRARY, createObject, resizeObject, type ObjectKind } from '../model/objects'
import { editOpening, openingAt, type Opening, type OpeningType } from '../model/openings'
import { detectRooms } from '../model/rooms'
import { closestPointOnSegment, createWall, distance, wallLength, type Vec2, type Wall } from '../model/walls'

type Store = Pick<typeof useStore, 'getState' | 'setState'>
type Input = Record<string, unknown>

/** Ids are shown to the model by their first characters, which is enough to tell things apart. */
const short = (id: string) => id.slice(0, 6)
const round = (n: number) => Number(n.toFixed(2))
const at = (p: Vec2) => `(${round(p.x)}, ${round(p.z)})`

/** Nothing in a home is further than this from the origin; beyond it is a slip such as centimetres given as metres. */
const MAX_COORDINATE = 500
const MAX_WALLS_AT_ONCE = 80
/** Wall ends this close to a moved wall are joined to it, and move with it. */
const JOINED = 0.02

function find<T extends { id: string }>(list: T[], id: unknown, what: string): T {
  const matches = typeof id === 'string' && id ? list.filter((x) => x.id.startsWith(id)) : []
  if (matches.length !== 1) throw new Error(`There is no ${what} with id "${String(id)}". Call get_scene for the ids.`)
  return matches[0]
}

function point(value: unknown, name: string): Vec2 {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE)) {
    throw new Error(`${name} must be two numbers [x, z] in metres.`)
  }
  return { x: value[0], z: value[1] }
}

function number(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`${name} must be a number from ${min} to ${max}.`)
  return value
}

/** The number if one was given, checked. */
const optional = (input: Input, name: string, min: number, max: number) => (input[name] === undefined ? undefined : number(input[name], name, min, max))

/** The finish in the input: any of colour, roughness and metalness. A new colour is a plain one, so it replaces a photo texture. */
function finish(input: Input): Partial<Material> {
  const look: Partial<Material> = {}
  if (input.color !== undefined) {
    if (typeof input.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(input.color)) throw new Error('color must be a hex colour like "#e8e4dc".')
    look.color = input.color.toLowerCase()
    look.textureId = null
  }
  const roughness = optional(input, 'roughness', 0, 1)
  const metalness = optional(input, 'metalness', 0, 1)
  if (roughness !== undefined) look.roughness = roughness
  if (metalness !== undefined) look.metalness = metalness
  return look
}

const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/** Adds an opening to a wall, with its own size if one is given. A message if it does not fit. */
function openingFor(wall: Wall, openings: Opening[], input: Input): Opening | string {
  const type: OpeningType = (input.type ?? input.kind) === 'window' ? 'window' : 'door'
  const position = number(input.position, 'position', 0, wallLength(wall))
  const standard = openingAt(wall, openings, type, position)
  const size = defined({ width: optional(input, 'width', 0.3, 6), height: optional(input, 'height', 0.3, 4), sill: optional(input, 'sill', 0, 3) })
  const made = standard && (Object.keys(size).length ? editOpening(standard, size, wall, [...openings, standard]) : standard)
  return made ?? `a ${type} does not fit at ${round(position)} m on wall ${short(wall.id)}, which is ${round(wallLength(wall))} m long (another opening is in the way, or the wall is too short)`
}

/** The scene as text for the model: everything it can change, with ids. */
export function describeScene(store: Store = useStore): string {
  const s = store.getState()
  if (s.walls.length === 0 && s.objects.length === 0) return 'The scene is empty. Axes: x runs across the plan (right is +), z runs down it (down is +), in metres.'
  const rooms = detectRooms(s.walls)
  const lines = ['Axes: x runs across the plan (right is +), z runs down it (down is +). Everything is in metres.', '', `Walls (${s.walls.length}):`]
  for (const w of s.walls) {
    lines.push(`- wall ${short(w.id)}: ${at(w.start)} to ${at(w.end)}, ${round(wallLength(w))} long, ${round(w.height)} high, ${round(w.thickness)} thick, colour ${w.material.color}`)
    for (const o of s.openings.filter((o) => o.wallId === w.id)) {
      lines.push(`  - ${o.type} ${short(o.id)}: centre ${round(o.position)} m from the wall's start, ${round(o.width)} wide, ${round(o.height)} high${o.sill ? `, sill ${round(o.sill)}` : ''}`)
    }
  }
  lines.push('', `Rooms (${rooms.length}, worked out from the walls):`)
  rooms.forEach((room, i) => {
    const m = s.roomMaterials[room.id] ?? s.roomDefaults
    lines.push(`- room ${i + 1}: ${round(room.area)} m2, centre ${at(room.centre)}, walls ${room.wallIds.map(short).join(' ')}, floor ${m.floor.color}, ceiling ${m.ceiling.color}`)
  })
  lines.push('', `Furniture (${s.objects.length}):`)
  for (const o of s.objects) {
    lines.push(`- ${o.kind} ${short(o.id)}: centre ${at(o.position)}, turned ${round(o.rotation)} degrees, ${round(o.size.width)} wide x ${round(o.size.depth)} deep x ${round(o.size.height)} high, colour ${o.material.color}`)
  }
  lines.push('', s.sun.enabled ? `Sun: on, ${round(s.sun.hour)} h, day ${s.sun.day} of the year.` : 'Sun: off (plain daylight).')
  const selected =
    (s.selectedWallId && `wall ${short(s.selectedWallId)}`) ||
    (s.selectedOpeningId && `opening ${short(s.selectedOpeningId)}`) ||
    (s.selectedObjectId && `furniture ${short(s.selectedObjectId)}`) ||
    (s.selectedRoomId && `room ${rooms.findIndex((r) => r.id === s.selectedRoomId) + 1}`)
  const more = s.alsoSelected.map((id) => `${s.walls.some((w) => w.id === id) ? 'wall' : 'furniture'} ${short(id)}`)
  if (selected && more.length) lines.push(`The user has selected ${selected} and ${more.join(', ')}: "these" or "them" in their message means those.`)
  else if (selected) lines.push(`The user has selected ${selected}: "this" or "it" in their message means that.`)
  return lines.join('\n')
}

const TOOLS: Record<string, (input: Input, store: Store) => string> = {
  get_scene: (_input, store) => describeScene(store),

  add_walls(input, store) {
    const list = Array.isArray(input.walls) ? (input.walls as Input[]) : []
    if (list.length === 0 || list.length > MAX_WALLS_AT_ONCE) throw new Error(`walls must be a list of 1 to ${MAX_WALLS_AT_ONCE} walls, each { start: [x, z], end: [x, z] }.`)
    const s = store.getState()
    const walls: Wall[] = []
    let openings = s.openings
    const notes: string[] = []
    for (const [i, item] of list.entries()) {
      const [start, end] = [point(item.start, `walls[${i}].start`), point(item.end, `walls[${i}].end`)]
      if (distance(start, end) < 0.05) throw new Error(`walls[${i}] has no length: its start and end are the same point.`)
      const props = defined({ height: optional({ ...input, ...item }, 'height', 1, 8), thickness: optional({ ...input, ...item }, 'thickness', 0.03, 1) })
      const wall = createWall(start, end, { ...s.wallDefaults, ...props })
      const look = finish({ ...input, ...item })
      walls.push(Object.keys(look).length ? { ...wall, material: { ...wall.material, ...look } } : wall)
      for (const o of Array.isArray(item.openings) ? (item.openings as Input[]) : []) {
        const made = openingFor(wall, openings, o)
        if (typeof made === 'string') notes.push(made)
        else openings = [...openings, made]
      }
    }
    store.setState({ walls: [...s.walls, ...walls], openings })
    const added = openings.length - s.openings.length
    return [
      `Added ${walls.length} wall${walls.length === 1 ? '' : 's'}: ${walls.map((w) => `${short(w.id)} (${round(wallLength(w))} m)`).join(', ')}.`,
      added ? `Added ${added} opening${added === 1 ? '' : 's'}.` : '',
      notes.length ? `Left out: ${notes.join('; ')}.` : '',
    ].filter(Boolean).join(' ')
  },

  update_wall(input, store) {
    const s = store.getState()
    const wall = find(s.walls, input.id, 'wall')
    const next: Wall = {
      ...wall,
      ...(input.start !== undefined && { start: point(input.start, 'start') }),
      ...(input.end !== undefined && { end: point(input.end, 'end') }),
      ...defined({ height: optional(input, 'height', 1, 8), thickness: optional(input, 'thickness', 0.03, 1) }),
      material: { ...wall.material, ...finish(input) },
    }
    if (distance(next.start, next.end) < 0.05) throw new Error('That would leave the wall with no length.')
    store.setState({ walls: s.walls.map((w) => (w.id === wall.id ? next : w)) })
    return `Wall ${short(wall.id)} now runs ${at(next.start)} to ${at(next.end)}, ${round(wallLength(next))} long, ${round(next.height)} high, ${round(next.thickness)} thick, colour ${next.material.color}.`
  },

  move_wall(input, store) {
    const s = store.getState()
    const wall = find(s.walls, input.id, 'wall')
    const [dx, dz] = [number(input.dx ?? 0, 'dx', -100, 100), number(input.dz ?? 0, 'dz', -100, 100)]
    if (dx === 0 && dz === 0) throw new Error('Give dx or dz, in metres: how far to move the wall.')
    const shift = (p: Vec2) => ({ x: p.x + dx, z: p.z + dz })
    // The ends of other walls that meet this one go with it, so rooms stay closed and those walls stretch or shrink.
    const joined = (p: Vec2) => distance(p, closestPointOnSegment(p, wall.start, wall.end)) <= JOINED
    let stretched = 0
    const walls = s.walls.map((w) => {
      if (w.id === wall.id) return { ...w, start: shift(w.start), end: shift(w.end) }
      const [a, b] = [joined(w.start), joined(w.end)]
      if (!a && !b) return w
      stretched++
      return { ...w, start: a ? shift(w.start) : w.start, end: b ? shift(w.end) : w.end }
    })
    if (walls.some((w) => wallLength(w) < 0.05)) throw new Error('That would squash a joined wall to nothing. Move it less, or delete that wall first.')
    store.setState({ walls })
    const moved = walls.find((w) => w.id === wall.id)!
    return `Moved wall ${short(wall.id)} to ${at(moved.start)} - ${at(moved.end)}. ${stretched} joined wall${stretched === 1 ? '' : 's'} stretched with it. Furniture did not move.`
  },

  delete_wall(input, store) {
    const s = store.getState()
    const wall = find(s.walls, input.id, 'wall')
    const gone = s.openings.filter((o) => o.wallId === wall.id).length
    store.setState({ walls: s.walls.filter((w) => w.id !== wall.id), openings: s.openings.filter((o) => o.wallId !== wall.id), selectedWallId: null, selectedOpeningId: null })
    return `Deleted wall ${short(wall.id)}${gone ? ` and the ${gone} opening${gone === 1 ? '' : 's'} in it` : ''}.`
  },

  paint_walls(input, store) {
    const s = store.getState()
    const look = finish(input)
    if (Object.keys(look).length === 0) throw new Error('Give a color, roughness or metalness.')
    let ids: Set<string> | null = null
    if (input.room !== undefined) {
      const rooms = detectRooms(s.walls)
      const room = rooms[number(input.room, 'room', 1, Math.max(rooms.length, 1)) - 1]
      if (!room) throw new Error('There are no rooms yet: a room needs a closed loop of walls.')
      ids = new Set(room.wallIds)
    }
    const walls = s.walls.map((w) => (!ids || ids.has(w.id) ? { ...w, material: { ...w.material, ...look } } : w))
    store.setState({ walls })
    const count = ids ? ids.size : walls.length
    return `Painted ${count} wall${count === 1 ? '' : 's'}${ids ? ` of room ${input.room}` : ''}. A wall has one finish for both of its sides, so a wall between two rooms changes in both.`
  },

  add_opening(input, store) {
    const s = store.getState()
    const wall = find(s.walls, input.wall, 'wall')
    const made = openingFor(wall, s.openings, input)
    if (typeof made === 'string') throw new Error(`Not added: ${made}.`)
    store.setState({ openings: [...s.openings, made] })
    return `Added ${made.type} ${short(made.id)} on wall ${short(wall.id)}: centre ${round(made.position)} m from its start, ${round(made.width)} wide, ${round(made.height)} high.`
  },

  update_opening(input, store) {
    const s = store.getState()
    const opening = find(s.openings, input.id, 'opening')
    const wall = s.walls.find((w) => w.id === opening.wallId)!
    const patch = defined({
      position: optional(input, 'position', 0, wallLength(wall)),
      width: optional(input, 'width', 0.3, 6),
      height: optional(input, 'height', 0.3, 4),
      sill: optional(input, 'sill', 0, 3),
      type: input.type === 'door' || input.type === 'window' ? (input.type as OpeningType) : undefined,
    })
    const edited = editOpening(opening, patch, wall, s.openings)
    if (!edited) throw new Error('That does not fit: it would run into another opening on the wall.')
    store.setState({ openings: s.openings.map((o) => (o.id === opening.id ? edited : o)) })
    return `The ${edited.type} ${short(edited.id)} is now centred ${round(edited.position)} m along wall ${short(wall.id)}, ${round(edited.width)} wide, ${round(edited.height)} high.`
  },

  delete_opening(input, store) {
    const s = store.getState()
    const opening = find(s.openings, input.id, 'opening')
    store.setState({ openings: s.openings.filter((o) => o.id !== opening.id), selectedOpeningId: null })
    return `Deleted the ${opening.type} ${short(opening.id)}. The wall is whole there again.`
  },

  add_furniture(input, store) {
    const s = store.getState()
    if (typeof input.kind !== 'string' || !(input.kind in LIBRARY)) throw new Error(`kind must be one of: ${Object.keys(LIBRARY).join(', ')}.`)
    const made = createObject(input.kind as ObjectKind, point(input.position, 'position'))
    const object = resizeObject(made, {
      rotation: optional(input, 'rotation', -360, 360) ?? 0,
      size: { ...made.size, ...defined({ width: optional(input, 'width', 0.1, 10), depth: optional(input, 'depth', 0.1, 10), height: optional(input, 'height', 0.1, 10) }) },
      material: { ...made.material, ...finish(input) },
    })
    store.setState({ objects: [...s.objects, object] })
    return `Added ${object.kind} ${short(object.id)} at ${at(object.position)}: ${round(object.size.width)} wide x ${round(object.size.depth)} deep x ${round(object.size.height)} high, turned ${round(object.rotation)} degrees.`
  },

  update_furniture(input, store) {
    const s = store.getState()
    const object = find(s.objects, input.id, 'piece of furniture')
    const next = resizeObject(object, {
      ...(input.position !== undefined && { position: point(input.position, 'position') }),
      ...defined({ rotation: optional(input, 'rotation', -360, 360) }),
      size: { ...object.size, ...defined({ width: optional(input, 'width', 0.1, 10), depth: optional(input, 'depth', 0.1, 10), height: optional(input, 'height', 0.1, 10) }) },
      material: { ...object.material, ...finish(input) },
    })
    store.setState({ objects: s.objects.map((o) => (o.id === object.id ? next : o)) })
    return `The ${next.kind} ${short(next.id)} is at ${at(next.position)}, turned ${round(next.rotation)} degrees, ${round(next.size.width)} wide x ${round(next.size.depth)} deep x ${round(next.size.height)} high, colour ${next.material.color}.`
  },

  delete_furniture(input, store) {
    const s = store.getState()
    const object = find(s.objects, input.id, 'piece of furniture')
    store.setState({ objects: s.objects.filter((o) => o.id !== object.id), selectedObjectId: null })
    return `Deleted the ${object.kind} ${short(object.id)}.`
  },

  set_room_finish(input, store) {
    const s = store.getState()
    const part = input.part === 'ceiling' ? 'ceiling' : input.part === 'floor' ? 'floor' : undefined
    if (!part) throw new Error('part must be "floor" or "ceiling".')
    const look = finish(input)
    if (Object.keys(look).length === 0) throw new Error('Give a color, roughness or metalness.')
    const change = (m: RoomMaterials): RoomMaterials => ({ ...m, [part]: { ...m[part], ...look } })
    if (input.room === undefined || input.room === 'all') {
      store.setState({ roomDefaults: change(s.roomDefaults), roomMaterials: Object.fromEntries(Object.entries(s.roomMaterials).map(([id, m]) => [id, change(m)])) })
      return `Every room's ${part} is now ${change(s.roomDefaults)[part].color}.`
    }
    const rooms = detectRooms(s.walls)
    const room = rooms[number(input.room, 'room', 1, Math.max(rooms.length, 1)) - 1]
    if (!room) throw new Error('There are no rooms yet: a room needs a closed loop of walls.')
    const next = change(s.roomMaterials[room.id] ?? s.roomDefaults)
    store.setState({ roomMaterials: { ...s.roomMaterials, [room.id]: next } })
    return `Room ${input.room}'s ${part} is now ${next[part].color}.`
  },

  set_sun(input, store) {
    const s = store.getState()
    const sun = {
      ...s.sun,
      ...(typeof input.enabled === 'boolean' && { enabled: input.enabled }),
      ...defined({ hour: optional(input, 'hour', 0, 24), day: optional(input, 'day', 1, 365), latitude: optional(input, 'latitude', -90, 90) }),
    }
    store.setState({ sun })
    return sun.enabled ? `The sun is on: ${round(sun.hour)} h on day ${sun.day} of the year.` : 'The sun is off: plain daylight.'
  },

  set_view(input, store) {
    const s = store.getState()
    if (input.mode === 'inside') {
      const [position, lookAt] = [point(input.position, 'position'), point(input.look_at, 'look_at')]
      if (distance(position, lookAt) < 0.05) throw new Error('look_at must be a different point from position.')
      const rooms = detectRooms(s.walls)
      const room = rooms.findIndex((r) => pointInPolygon(position, r.outline))
      if (room < 0) {
        const centres = rooms.map((r, i) => `room ${i + 1} at ${at(r.centre)}`).join(', ')
        throw new Error(`${at(position)} is not inside a room, so walls would block the view. ${centres ? `Stand inside one: ${centres}.` : 'There are no rooms yet.'}`)
      }
      s.walkFrom(position, lookAt)
      return `Standing in room ${room + 1} at ${at(position)}, at eye height (1.6 m), facing ${at(lookAt)}. Ceilings and full-height walls are shown. The user can look around by dragging and walk with the arrow keys.`
    }
    if (input.mode === 'overview' || input.mode === 'top') {
      if (s.tool !== 'none') s.setTool('none')
      // Cut the walls low unless told otherwise: at full height they hide the rooms from outside.
      const cutaway = input.mode === 'overview' && input.cutaway !== false
      store.setState({ cutaway })
      store.getState().setViewMode(input.mode === 'top' ? 'top' : '3d')
      store.getState().frameModel()
      return input.mode === 'top' ? 'Showing the plan from straight above.' : `Showing the whole model from outside, ${cutaway ? 'with the walls cut low so the rooms can be seen into' : 'with the walls at full height'}.`
    }
    throw new Error('mode must be "inside" (with position and look_at), "overview" or "top".')
  },
}

export const SCENE_TOOL_NAMES = Object.keys(TOOLS)

/** Runs one of the tools above. Throws, changing nothing, if the tool or its input is wrong. */
export function applySceneTool(name: string, input: Input, store: Store = useStore): string {
  const tool = TOOLS[name]
  if (!tool) throw new Error(`Unknown tool: ${name}`)
  return tool(input, store)
}
