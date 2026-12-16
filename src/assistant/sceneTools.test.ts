import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UNDO_PAUSE, useStore } from '../store'
import { ROOM_DEFAULTS } from '../model/materials'
import { DEFAULT_SUN } from '../model/sun'
import { detectRooms } from '../model/rooms'
import { applySceneTool as run, describeScene } from './sceneTools'

const state = () => useStore.getState()
const short = (id: string) => id.slice(0, 6)
/** A 5 x 4 m room, corners at (0,0) and (5,4): top, right, bottom, left. */
const ROOM = { walls: [{ start: [0, 0], end: [5, 0] }, { start: [5, 0], end: [5, 4] }, { start: [5, 4], end: [0, 4] }, { start: [0, 4], end: [0, 0] }] }

beforeEach(() => {
  useStore.setState({
    walls: [], openings: [], objects: [], lights: [], past: [], future: [], roomDefaults: ROOM_DEFAULTS, roomMaterials: {}, textures: {}, sun: DEFAULT_SUN,
    selectedWallId: null, selectedOpeningId: null, selectedObjectId: null, selectedRoomId: null,
    tool: 'none', viewMode: '3d', cutaway: false, walkStart: null, frameExtent: null,
  })
})

describe('walls', () => {
  it('adds walls that close into a room the editor recognises', () => {
    expect(run('add_walls', ROOM)).toMatch(/^Added 4 walls: \w{6} \(5 m\), \w{6} \(4 m\)/)
    expect(state().walls).toHaveLength(4)
    expect(detectRooms(state().walls)).toHaveLength(1)
  })

  it('adds walls with their doors and windows in one go, as a floor plan gives them', () => {
    const text = run('add_walls', {
      height: 2.5,
      walls: [{ start: [0, 0], end: [5, 0], openings: [{ kind: 'window', position: 2.5, width: 1.5 }, { kind: 'door', position: 4.4, width: 0.8 }] }],
    })
    expect(text).toContain('Added 2 openings.')
    expect(state().walls[0].height).toBe(2.5)
    expect(state().openings.map((o) => [o.type, o.position, o.width])).toEqual([['window', 2.5, 1.5], ['door', 4.4, 0.8]])
  })

  it('says which openings did not fit, and still adds the rest', () => {
    const text = run('add_walls', { walls: [{ start: [0, 0], end: [3, 0], openings: [{ kind: 'door', position: 1 }, { kind: 'door', position: 1.2 }] }] })
    expect(text).toContain('Added 1 opening.')
    expect(text).toContain('Left out: a door does not fit at 1.2 m')
    expect(state().openings).toHaveLength(1)
  })

  it('refuses bad walls and changes nothing', () => {
    expect(() => run('add_walls', { walls: [] })).toThrow('list of 1 to 80')
    expect(() => run('add_walls', { walls: [{ start: [0, 0], end: [0, 0] }] })).toThrow('no length')
    expect(() => run('add_walls', { walls: [{ start: [0, 0], end: [500000, 0] }] })).toThrow('two numbers [x, z] in metres')
    expect(() => run('add_walls', { walls: [{ start: [0, 0], end: [5, 0] }, { start: 'here', end: [1, 1] }] })).toThrow('walls[1].start')
    expect(state().walls).toEqual([])
  })

  it('moves a wall and stretches the walls joined to it, so the room stays closed', () => {
    run('add_walls', ROOM)
    const right = state().walls[1]
    expect(run('move_wall', { id: short(right.id), dx: 1 })).toContain('2 joined walls stretched with it')
    const [top, moved, bottom, left] = state().walls
    expect([moved.start.x, moved.end.x]).toEqual([6, 6])
    expect(top.end.x).toBe(6)
    expect(bottom.start.x).toBe(6)
    expect(left).toEqual(state().walls[3])
    const rooms = detectRooms(state().walls)
    expect(rooms).toHaveLength(1)
    expect(rooms[0].area).toBeGreaterThan(20) // was just under 5 x 4, now just under 6 x 4
  })

  it('will not squash a joined wall to nothing', () => {
    run('add_walls', ROOM)
    expect(() => run('move_wall', { id: short(state().walls[1].id), dx: -5 })).toThrow('squash')
    expect(state().walls[1].start.x).toBe(5)
  })

  it('changes one wall, paints all of them, or only a room', () => {
    run('add_walls', { walls: [...ROOM.walls, { start: [8, 0], end: [9, 0] }] })
    const id = short(state().walls[0].id)
    expect(run('update_wall', { id, height: 3, color: '#AABBCC' })).toContain('3 high')
    expect(state().walls[0]).toMatchObject({ height: 3, material: { color: '#aabbcc' } })
    expect(run('paint_walls', { color: '#112233', room: 1 })).toContain('Painted 4 walls of room 1')
    expect(state().walls.map((w) => w.material.color)).toEqual(['#112233', '#112233', '#112233', '#112233', '#e8e4dc'])
    run('paint_walls', { color: '#445566' })
    expect(new Set(state().walls.map((w) => w.material.color))).toEqual(new Set(['#445566']))
  })

  it('deletes a wall with its openings, and names a missing id', () => {
    run('add_walls', { walls: [{ start: [0, 0], end: [5, 0], openings: [{ kind: 'door', position: 2 }] }] })
    expect(() => run('delete_wall', { id: 'zzzzzz' })).toThrow('There is no wall with id "zzzzzz". Call get_scene for the ids.')
    expect(run('delete_wall', { id: short(state().walls[0].id) })).toContain('and the 1 opening in it')
    expect(state().walls).toEqual([])
    expect(state().openings).toEqual([])
  })
})

describe('openings', () => {
  it('adds, changes and deletes a door, refusing one that does not fit', () => {
    run('add_walls', { walls: [{ start: [0, 0], end: [5, 0] }] })
    const wall = short(state().walls[0].id)
    expect(run('add_opening', { wall, type: 'door', position: 1 })).toMatch(/^Added door \w{6} on wall/)
    expect(() => run('add_opening', { wall, type: 'window', position: 1.3 })).toThrow('Not added: a window does not fit')
    run('add_opening', { wall, type: 'window', position: 3.5, width: 1.4 })
    const [door, window] = state().openings
    expect(window).toMatchObject({ type: 'window', width: 1.4 })
    expect(() => run('update_opening', { id: short(door.id), position: 3.4 })).toThrow('run into another opening')
    run('update_opening', { id: short(door.id), position: 1.5, width: 1 })
    expect(state().openings[0]).toMatchObject({ position: 1.5, width: 1 })
    run('delete_opening', { id: short(window.id) })
    expect(state().openings).toHaveLength(1)
  })
})

describe('furniture and finishes', () => {
  it('places a library piece at a size and colour, then moves, turns and deletes it', () => {
    expect(run('add_furniture', { kind: 'sofa', position: [2, 3], width: 1.95, depth: 0.5, height: 0.41, color: '#6b7f99' })).toContain('1.95 wide x 0.5 deep x 0.41 high')
    const sofa = state().objects[0]
    expect(sofa).toMatchObject({ kind: 'sofa', position: { x: 2, z: 3 }, size: { width: 1.95, depth: 0.5, height: 0.41 }, material: { color: '#6b7f99' } })
    run('update_furniture', { id: short(sofa.id), position: [1, 1], rotation: 90 })
    expect(state().objects[0]).toMatchObject({ position: { x: 1, z: 1 }, rotation: 90, size: sofa.size })
    run('delete_furniture', { id: short(sofa.id) })
    expect(state().objects).toEqual([])
  })

  it('lists the kinds when asked for one that does not exist', () => {
    expect(() => run('add_furniture', { kind: 'piano', position: [0, 0] })).toThrow('kind must be one of: bed, sofa, curvedSofa, table')
    expect(() => run('add_furniture', { kind: '__proto__', position: [0, 0] })).toThrow('kind must be one of')
    expect(() => run('add_furniture', { kind: 'constructor', position: [0, 0] })).toThrow('kind must be one of')
  })

  it('sets a room\'s floor, or every room\'s, and the sun', () => {
    run('add_walls', ROOM)
    // Defaults already use planks; a colour change keeps the pattern.
    expect(run('set_room_finish', { room: 1, part: 'floor', color: '#b98c5a' })).toBe("Room 1's floor is now #b98c5a, planks.")
    const room = detectRooms(state().walls)[0]
    expect(state().roomMaterials[room.id].floor).toMatchObject({ color: '#b98c5a', pattern: 'planks' })
    expect(run('set_room_finish', { room: 1, part: 'floor', pattern: 'tiles' })).toBe("Room 1's floor is now #b98c5a, tiles.")
    expect(state().roomMaterials[room.id].floor.pattern).toBe('tiles')
    expect(() => run('set_room_finish', { part: 'ceiling', pattern: 'planks' })).toThrow('pattern is only for a floor')
    run('set_room_finish', { part: 'ceiling', color: '#ffffff' })
    expect(state().roomDefaults.ceiling.color).toBe('#ffffff')
    expect(state().roomMaterials[room.id]).toMatchObject({ floor: { color: '#b98c5a', pattern: 'tiles' }, ceiling: { color: '#ffffff' } })
    expect(() => run('set_room_finish', { room: 4, part: 'floor', color: '#000000' })).toThrow('room must be a number from 1 to 1')

    const textureId = state().addTextureUrl('data:image/png;base64,abc', 'Photo 1')
    expect(run('set_room_finish', { room: 1, part: 'floor', textureId, tile_size: 0.3 })).toBe("Room 1's floor is now #ffffff, photo.")
    expect(state().roomMaterials[room.id].floor).toMatchObject({ textureId, pattern: null, color: '#ffffff', tileSize: 0.3 })
    expect(() => run('set_room_finish', { part: 'ceiling', textureId })).toThrow('photo texture is only for a floor')
    expect(run('paint_walls', { room: 1, textureId, tile_size: 0.5 })).toContain('with a photo')
    expect(state().walls[0].material).toMatchObject({ textureId, tileSize: 0.5, color: '#ffffff' })
    expect(run('get_scene', {})).toContain('photo (0.5 m)')
    expect(run('get_scene', {})).toContain('floor #ffffff, photo (0.3 m)')
    expect(() => run('set_room_finish', { room: 1, part: 'floor', textureId: 'missing' })).toThrow('not in the project')
    expect(() => run('set_room_finish', { room: 1, part: 'floor', textureId: '__proto__' })).toThrow('not in the project')

    expect(run('set_sun', { enabled: true, hour: 18 })).toContain('18 h')
    expect(state().sun).toMatchObject({ enabled: true, hour: 18 })
  })
})

describe('set_view', () => {
  it('stands inside a room facing a point, which starts a walk there', () => {
    run('add_walls', ROOM)
    expect(run('set_view', { mode: 'inside', position: [4, 3], look_at: [1, 1] })).toContain('Standing in room 1 at (4, 3), at eye height')
    expect(state().tool).toBe('walk')
    // Facing from (4, 3) toward (1, 1): the walk camera looks along -z at yaw 0.
    expect(state().walkStart).toMatchObject({ x: 4, z: 3 })
    const { yaw } = state().walkStart!
    expect(-Math.sin(yaw)).toBeCloseTo(-3 / Math.hypot(3, 2))
    expect(-Math.cos(yaw)).toBeCloseTo(-2 / Math.hypot(3, 2))
  })

  it('refuses to stand outside every room, and says where the rooms are', () => {
    run('add_walls', ROOM)
    expect(() => run('set_view', { mode: 'inside', position: [9, 9], look_at: [1, 1] })).toThrow('(9, 9) is not inside a room, so walls would block the view. Stand inside one: room 1 at (2.5, 2).')
    expect(() => run('set_view', { mode: 'inside', position: [1, 1], look_at: [1, 1] })).toThrow('different point')
    expect(state().tool).not.toBe('walk')
  })

  it('goes back out to an overview with the walls cut low, or to the plan from above', () => {
    run('add_walls', ROOM)
    run('set_view', { mode: 'inside', position: [4, 3], look_at: [1, 1] })
    expect(run('set_view', { mode: 'overview' })).toContain('walls cut low')
    expect(state()).toMatchObject({ tool: 'none', viewMode: '3d', cutaway: true, frameExtent: { x: 2.5, z: 2, width: 6, depth: 5 } })
    expect(run('set_view', { mode: 'overview', cutaway: false })).toContain('full height')
    expect(state().cutaway).toBe(false)
    run('set_view', { mode: 'top' })
    expect(state()).toMatchObject({ viewMode: 'top', cutaway: false })
    expect(() => run('set_view', { mode: 'sideways' })).toThrow('mode must be')
  })
})

describe('describeScene', () => {
  it('says so when the scene is empty', () => {
    expect(describeScene()).toContain('The scene is empty.')
  })

  it('lists everything with the ids the tools take, and what the user has selected', () => {
    run('add_walls', { walls: [{ ...ROOM.walls[0], openings: [{ kind: 'door', position: 2 }] }, ...ROOM.walls.slice(1)] })
    run('add_furniture', { kind: 'bed', position: [1.5, 2] })
    const wall = state().walls[0]
    useStore.setState({ selectedWallId: wall.id })
    const text = describeScene()
    expect(text).toContain(`- wall ${short(wall.id)}: (0, 0) to (5, 0), 5 long, 2.7 high, 0.15 thick, #e8e4dc`)
    expect(text).toMatch(/floor #[0-9a-f]+, planks/)
    expect(text).toContain(`  - door ${short(state().openings[0].id)}: centre 2 m from the wall's start, 0.9 wide, 2.1 high`)
    expect(text).toMatch(/- room 1: \d+(\.\d+)? m2, centre \(2\.5, 2\)/)
    expect(text).toContain(`- bed ${short(state().objects[0].id)}: centre (1.5, 2)`)
    expect(text).toContain(`The user has selected wall ${short(wall.id)}`)
  })
})

describe('undo', () => {
  it('takes back what a tool did, like any edit made by hand', () => {
    vi.useFakeTimers()
    vi.advanceTimersByTime(UNDO_PAUSE + 1) // edits closer together than this are one step
    run('add_walls', ROOM)
    vi.advanceTimersByTime(UNDO_PAUSE + 1)
    run('add_furniture', { kind: 'bed', position: [1, 1] })
    state().undo()
    expect(state().objects).toEqual([])
    expect(state().walls).toHaveLength(4)
    state().undo()
    expect(state().walls).toEqual([])
    vi.useRealTimers()
  })

  it('rejects a tool it does not have', () => {
    expect(() => run('launch_missiles', {})).toThrow('Unknown tool: launch_missiles')
    expect(() => run('__proto__', {})).toThrow('Unknown tool')
    expect(() => run('constructor', {})).toThrow('Unknown tool')
  })
})
