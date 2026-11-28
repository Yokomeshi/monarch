// The camera the model can place with set_camera: a point to stand at and a point to look at, in
// metres, or back to the view of the whole scene. Checked here, before anything reaches the viewport.

export type Vec3 = [number, number, number]

export type CameraRequest = { mode: 'overview' } | { mode: 'eye'; position: Vec3; lookAt: Vec3; fov: number }

/** Where the viewport put the camera, and whether that is inside the room (null when the scene has no room or walls). */
export interface CameraResult {
  inside: boolean | null
}

const DEFAULT_FOV = 65
const FOV_RANGE: [number, number] = [20, 110]
/** Nothing in a room is further than this from the origin; anything beyond is a slip such as centimetres given as metres. */
const MAX_COORDINATE = 500

const vec3 = (value: unknown): Vec3 | undefined =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE) ? (value as Vec3) : undefined

/** The request for the tool's input, or what is wrong with it, as text for the model. */
export function parseCamera(input: Record<string, unknown>): CameraRequest | string {
  if (input.mode === 'overview') return { mode: 'overview' }
  const position = vec3(input.position)
  const lookAt = vec3(input.look_at)
  if (!position) return `position must be three numbers [x, y, z] in metres, each within ${MAX_COORDINATE} m of the origin.`
  if (!lookAt) return `look_at must be three numbers [x, y, z] in metres, each within ${MAX_COORDINATE} m of the origin.`
  if (Math.hypot(position[0] - lookAt[0], position[1] - lookAt[1], position[2] - lookAt[2]) < 0.01) return 'look_at must be a different point from position.'
  const fov = input.fov === undefined ? DEFAULT_FOV : Number(input.fov)
  if (!(fov >= FOV_RANGE[0] && fov <= FOV_RANGE[1])) return `fov must be between ${FOV_RANGE[0]} and ${FOV_RANGE[1]} degrees.`
  return { mode: 'eye', position, lookAt, fov }
}

const at = (v: Vec3) => `(${v.map((n) => Number(n.toFixed(2))).join(', ')})`

/** What the model is told once the camera has moved. */
export function describeCamera(request: CameraRequest, result: CameraResult): string {
  if (request.mode === 'overview') return 'The camera is back to the overview, framing the whole scene.'
  const where = `The camera is at ${at(request.position)} looking at ${at(request.lookAt)}, field of view ${request.fov} degrees.`
  if (result.inside === false) return `${where} It is outside the room, so the walls will block the view. Move it inside.`
  return result.inside === true ? `${where} It is inside the room.` : where
}
