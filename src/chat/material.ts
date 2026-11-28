// Changing how things in the 3D scene look with set_material: colour, shine, and a floor texture.
// Only looks. Sizes and positions are the measured truth and this cannot touch them. Checked here
// before anything reaches the viewport.

export type FloorTexture = 'planks' | 'tiles' | 'none'

export interface MaterialRequest {
  /** 'floor', 'ceiling' or 'walls' (the surfaces of room() and walls()), 'doors' or 'windows' (the leaves and the glass), or the .name of an object in the scene. */
  target: string
  /** '#rrggbb'. With a texture, the colour the texture is made in. */
  color?: string
  /** 0 is a mirror, 1 is chalk. */
  roughness?: number
  /** 0 is plastic or wood or paint, 1 is metal. */
  metalness?: number
  /** Floor only. */
  texture?: FloorTexture
}

/** What the viewport found: how many meshes it changed, and the targets that exist. */
export interface MaterialResult {
  changed: number
  targets: string[]
}

const TEXTURES: FloorTexture[] = ['planks', 'tiles', 'none']

const unit = (value: unknown): number | undefined => (typeof value === 'number' && value >= 0 && value <= 1 ? value : undefined)

/** The request for the tool's input, or what is wrong with it, as text for the model. */
export function parseMaterial(input: Record<string, unknown>): MaterialRequest | string {
  const target = typeof input.target === 'string' ? input.target.trim() : ''
  if (!target || target.length > 64) return 'target must be floor, ceiling, walls, doors, windows, or the .name of an object in the scene.'
  const request: MaterialRequest = { target }
  if (input.color !== undefined) {
    if (typeof input.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(input.color)) return 'color must be a hex colour like "#b98c5a".'
    request.color = input.color.toLowerCase()
  }
  for (const key of ['roughness', 'metalness'] as const) {
    if (input[key] === undefined) continue
    const value = unit(input[key])
    if (value === undefined) return `${key} must be a number from 0 to 1.`
    request[key] = value
  }
  if (input.texture !== undefined) {
    if (!TEXTURES.includes(input.texture as FloorTexture)) return `texture must be one of: ${TEXTURES.join(', ')}.`
    if (target !== 'floor') return 'texture works on the floor only. Use color, roughness and metalness for other things.'
    request.texture = input.texture as FloorTexture
  }
  if (request.color === undefined && request.roughness === undefined && request.metalness === undefined && request.texture === undefined) {
    return 'Give at least one of color, roughness, metalness or texture.'
  }
  return request
}

/** The message when nothing matched: what exists, so the model can try again. */
export function unknownTarget(target: string, targets: string[]): string {
  return `Nothing in the scene is called "${target}". You can change: ${targets.length ? targets.join(', ') : 'nothing yet, because the scene is empty'}.`
}

/** What the model is told once the change is made. */
export function describeMaterial(request: MaterialRequest, result: MaterialResult): string {
  const { target, ...changes } = request
  const what = Object.entries(changes).map(([key, value]) => `${key} ${value}`).join(', ')
  return `Changed the ${target} (${result.changed} ${result.changed === 1 ? 'piece' : 'pieces'}): ${what}. It stays this way when the scene is redrawn. Sizes and positions are unchanged.`
}
