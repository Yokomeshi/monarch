// Furniture and other placed objects. An object is data: a kind from the library, a place,
// a rotation and a size. Its shape is derived from those, as blocks that resize sensibly.

import type { Material } from './materials'
import type { Vec2 } from './walls'

export interface Size3 {
  /** Left to right when facing the piece, in metres. */
  width: number
  /** Front to back. */
  depth: number
  height: number
}

export type CabinetKind = 'baseCabinet' | 'wallCabinet' | 'tallCabinet'

export type ObjectKind = 'bed' | 'sofa' | 'curvedSofa' | 'table' | 'chair' | 'desk' | 'wardrobe' | 'bookshelf' | 'counter' | 'bathtub' | 'shower' | 'toilet' | 'sink' | 'fridge' | 'stove' | 'fireplace' | CabinetKind

/** How a cabinet's front is divided. */
export interface CabinetOptions {
  fronts: 'doors' | 'drawers'
}

export interface PlacedObject {
  id: string
  /** A piece from the library, or 'model' for an imported 3D model file. */
  kind: ObjectKind | 'model'
  /** For kind 'model': which imported file to draw. */
  modelId?: string
  /** Centre of the piece on the floor, in world metres. */
  position: Vec2
  /** Degrees counter-clockwise as seen in Top view, 0 to 360. */
  rotation: number
  size: Size3
  material: Material
  /** For cabinets: how the front is divided. */
  cabinet?: CabinetOptions
  /** Metres from the floor to the underside of the piece. Absent means it stands on the floor. */
  elevation?: number
}

export const isCabinet = (kind: PlacedObject['kind']): kind is CabinetKind =>
  kind === 'baseCabinet' || kind === 'wallCabinet' || kind === 'tallCabinet'

/**
 * One block of a piece. Local coordinates: x across the width, y up from the floor,
 * z across the depth with the back of the piece at -z. `position` is the block's centre.
 */
export interface Part {
  size: [number, number, number]
  position: [number, number, number]
  /** Soft or contrasting parts (mattress, cushions, worktop, doors), drawn in a lighter tone. */
  accent?: boolean
  /** Yaw in radians around the part's centre. Absent means axis-aligned. */
  yaw?: number
}

const part = (w: number, h: number, d: number, x: number, bottom: number, z: number, accent?: boolean, yaw?: number): Part => ({
  size: [w, h, d],
  position: [x, bottom + h / 2, z],
  ...(accent && { accent }),
  ...(yaw !== undefined && yaw !== 0 && { yaw }),
})

/** Four of the same block, one at each corner. */
const corners = (w: number, h: number, d: number, x: number, z: number): Part[] =>
  [-1, 1].flatMap((sx) => [-1, 1].map((sz) => part(w, h, d, sx * x, 0, sz * z)))

interface Definition {
  name: string
  size: Size3
  color: string
  roughness: number
  /** Defaults a new piece of this kind starts with. */
  cabinet?: CabinetOptions
  elevation?: number
  parts: (s: Size3, cabinet?: CabinetOptions) => Part[]
}

const WOOD = { color: '#a8773f', roughness: 0.6 }

const PORCELAIN = { color: '#f2f1ec', roughness: 0.3 }

const DOORS: CabinetOptions = { fronts: 'doors' }

/**
 * A cabinet: an optional toe-kick plinth, the carcass, an optional worktop, and a grid of
 * fronts on the front face, each with a handle. Doors are columns no wider than 0.6 m
 * (two tiers of them on a tall cabinet); drawers are full-width rows no taller than 0.3 m.
 */
function cabinetParts(kind: CabinetKind, { width: W, depth: D, height: H }: Size3, fronts: CabinetOptions['fronts']): Part[] {
  const plinth = kind === 'wallCabinet' ? 0 : Math.min(0.1, 0.15 * H)
  const worktop = kind === 'baseCabinet' ? Math.min(0.04, 0.2 * H) : 0
  const slab = Math.min(0.02, D / 4)
  const grip = Math.min(0.02, D / 8)
  const toe = Math.min(0.05, D / 4)
  const carcassD = D - slab - grip
  const faceH = H - plinth - worktop
  const gap = Math.min(0.004, 0.02 * W, 0.02 * faceH)
  const drawers = fronts === 'drawers'
  // The small allowance keeps rounding from adding a door to an exact multiple of 0.6 m.
  const cols = drawers ? 1 : Math.max(1, Math.ceil(W / 0.6 - 1e-9))
  const rows = drawers ? Math.max(1, Math.ceil(faceH / 0.3 - 1e-9)) : kind === 'tallCabinet' ? 2 : 1
  const w = (W - gap * (cols + 1)) / cols
  const h = (faceH - gap * (rows + 1)) / rows
  const slabZ = -D / 2 + carcassD + slab / 2
  const gripZ = D / 2 - grip / 2
  // A drawer has a bar across its middle. A door has an upright bar by its opening edge,
  // at the end nearer the hand: the top of a low door, the bottom of a high one.
  const gripW = drawers ? Math.min(0.16, 0.4 * w) : Math.min(0.012, 0.1 * w)
  const gripH = drawers ? Math.min(0.012, 0.1 * h) : Math.min(0.12, 0.3 * h)
  const insetX = Math.min(0.03, 0.1 * w)
  const insetY = Math.min(0.05, 0.1 * h)
  const parts: Part[] = []
  if (plinth > 0) parts.push(part(W, plinth, carcassD - toe, 0, 0, -D / 2 + (carcassD - toe) / 2))
  parts.push(part(W, faceH, carcassD, 0, plinth, -D / 2 + carcassD / 2))
  if (worktop > 0) parts.push(part(W, worktop, D, 0, H - worktop, 0, true))
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = -W / 2 + gap + w / 2 + col * (w + gap)
      const bottom = plinth + gap + row * (h + gap)
      parts.push(part(w, h, slab, x, bottom, slabZ))
      if (drawers) parts.push(part(gripW, gripH, grip, x, bottom + (h - gripH) / 2, gripZ, true))
      else {
        const side = col % 2 === 0 ? 1 : -1
        const high = kind === 'wallCabinet' || row === 1
        const gripBottom = high ? bottom + insetY : bottom + h - insetY - gripH
        parts.push(part(gripW, gripH, grip, x + side * (w / 2 - insetX - gripW / 2), gripBottom, gripZ, true))
      }
    }
  }
  return parts
}

const cabinet = (kind: CabinetKind, name: string, size: Size3, elevation?: number): Definition => ({
  name,
  size,
  color: '#6f7f8c',
  roughness: 0.5,
  cabinet: DOORS,
  ...(elevation !== undefined && { elevation }),
  parts: (s, options = DOORS) => cabinetParts(kind, s, options.fronts),
})

// Fixed details (leg and panel thicknesses) are capped by a share of the piece's size,
// so every part stays inside the stated dimensions at any size.
export const LIBRARY: Record<ObjectKind, Definition> = {
  bed: {
    name: 'Bed',
    size: { width: 1.6, depth: 2, height: 0.9 },
    color: '#8a6a4a',
    roughness: 0.7,
    parts: ({ width: W, depth: D, height: H }) => {
      const head = Math.min(0.06, D * 0.1)
      const base = 0.35 * H
      const mattress = 0.25 * H
      const pillow = (D - head) * 0.2
      const pillowZ = -D / 2 + head + (D - head) * 0.03 + pillow / 2
      return [
        part(W, base, D, 0, 0, 0),
        part(W, H, head, 0, 0, -D / 2 + head / 2),
        part(W * 0.96, mattress, D - head, 0, base, head / 2, true),
        part(W * 0.4, 0.1 * H, pillow, -W * 0.24, base + mattress, pillowZ, true),
        part(W * 0.4, 0.1 * H, pillow, W * 0.24, base + mattress, pillowZ, true),
      ]
    },
  },
  sofa: {
    name: 'Sofa',
    size: { width: 2, depth: 0.9, height: 0.8 },
    color: '#7d8794',
    roughness: 1,
    parts: ({ width: W, depth: D, height: H }) => {
      const seat = 0.45 * H
      const back = 0.22 * D
      const arm = 0.12 * W
      return [
        part(W, seat, D, 0, 0, 0),
        part(W, H - seat, back, 0, seat, -D / 2 + back / 2),
        part(arm, 0.3 * H, D - back, -(W - arm) / 2, seat, back / 2),
        part(arm, 0.3 * H, D - back, (W - arm) / 2, seat, back / 2),
        part(W - 2 * arm, 0.08 * H, D - back, 0, seat, back / 2, true),
      ]
    },
  },
  // Arc opening toward +z; outer curve is the back. Built in an inset of the stated
  // box, then each segment is shrunk until its yawed corners stay inside.
  curvedSofa: {
    name: 'Curved sofa',
    size: { width: 2.2, depth: 1.1, height: 0.8 },
    color: '#7d8794',
    roughness: 1,
    parts: ({ width: W, depth: D, height: H }) => {
      const seatH = 0.45 * H
      const n = Math.max(5, Math.min(11, Math.round(W / 0.32)))
      const inset = Math.min(W, D) * 0.08
      const Wi = Math.max(0.05, W - 2 * inset)
      const Di = Math.max(0.05, D - 2 * inset)
      const backT = Math.min(0.14 * Di, 0.12, Di * 0.35)
      const seatD0 = Math.max(0.02, Math.min(0.45 * Di, Di - backT - 0.02))
      // Keep the arc under 180° so width peaks at the ends, not mid-span.
      const half = Math.min(2 * Math.atan2(2 * Di, Wi), Math.PI * 0.4)
      const R = (Wi / 2) / Math.sin(half)
      // Pin the back to the rear of the inset box; a shallow arc need not fill the depth.
      const cz = R - (D / 2 - inset)
      const step = (2 * half) / n
      const hx = W / 2
      const hz = D / 2
      const fit = (w0: number, d0: number, x: number, z: number, yaw: number): [number, number] => {
        let w = Math.max(1e-4, w0)
        let d = Math.max(1e-4, d0)
        // Centre must sit inside; otherwise no positive size fits.
        if (Math.abs(x) > hx || Math.abs(z) > hz) return [1e-4, 1e-4]
        const cos = Math.cos(yaw)
        const sin = Math.sin(yaw)
        for (let k = 0; k < 24; k++) {
          let ok = true
          for (const lx of [-w / 2, w / 2]) {
            for (const lz of [-d / 2, d / 2]) {
              if (Math.abs(x + lx * cos + lz * sin) > hx + 1e-12 || Math.abs(z - lx * sin + lz * cos) > hz + 1e-12) {
                ok = false
              }
            }
          }
          if (ok) return [w, d]
          w *= 0.85
          d *= 0.85
        }
        return [Math.max(1e-4, w), Math.max(1e-4, d)]
      }
      const out: Part[] = []
      for (let i = 0; i < n; i++) {
        const θ = -half + step * (i + 0.5)
        const c = Math.cos(θ)
        const s = Math.sin(θ)
        const seatR = Math.max(1e-4, R - backT - seatD0 / 2)
        const backR = Math.max(1e-4, R - backT / 2)
        const seatX = seatR * s
        const seatZ = cz - seatR * c
        const backX = backR * s
        const backZ = cz - backR * c
        if (Math.abs(seatX) > hx || Math.abs(seatZ) > hz || Math.abs(backX) > hx || Math.abs(backZ) > hz) continue
        const [seatW, seatD] = fit(2 * seatR * Math.sin(step / 2) * 0.9, seatD0, seatX, seatZ, θ)
        const [backW, backD] = fit(2 * backR * Math.sin(step / 2) * 0.9, backT, backX, backZ, θ)
        const [cushW, cushD] = fit(seatW * 0.9, seatD * 0.8, seatX, seatZ, θ)
        out.push(
          part(seatW, seatH, seatD, seatX, 0, seatZ, false, θ),
          part(backW, H - seatH, backD, backX, seatH, backZ, false, θ),
          part(cushW, Math.max(1e-4, 0.08 * H), cushD, seatX, seatH, seatZ, true, θ),
        )
      }
      // Degenerate sizes: a short straight sofa still inside the box.
      if (out.length === 0) {
        const d = Math.min(Di, seatD0 + backT)
        out.push(
          part(Wi, seatH, d, 0, 0, -D / 2 + inset + d / 2),
          part(Wi, H - seatH, backT, 0, seatH, -D / 2 + inset + backT / 2),
        )
      }
      return out
    },
  },
  table: {
    name: 'Table',
    size: { width: 1.6, depth: 0.9, height: 0.75 },
    ...WOOD,
    parts: ({ width: W, depth: D, height: H }) => {
      const top = Math.min(0.05, 0.2 * H)
      const leg = Math.min(0.07, W / 4, D / 4)
      return [part(W, top, D, 0, H - top, 0), ...corners(leg, H - top, leg, (W - leg) / 2, (D - leg) / 2)]
    },
  },
  chair: {
    name: 'Chair',
    size: { width: 0.45, depth: 0.5, height: 0.9 },
    ...WOOD,
    parts: ({ width: W, depth: D, height: H }) => {
      const leg = Math.min(0.04, W / 4, D / 4)
      const seatY = 0.45 * H
      const seat = 0.06 * H
      return [
        ...corners(leg, seatY, leg, (W - leg) / 2, (D - leg) / 2),
        part(W, seat, D, 0, seatY, 0),
        part(W, H - seatY - seat, leg, 0, seatY + seat, -D / 2 + leg / 2),
      ]
    },
  },
  desk: {
    name: 'Desk',
    size: { width: 1.4, depth: 0.7, height: 0.75 },
    ...WOOD,
    parts: ({ width: W, depth: D, height: H }) => {
      const top = Math.min(0.04, 0.2 * H)
      const panel = Math.min(0.04, W / 4)
      const modesty = Math.min(0.02, D / 4)
      return [
        part(W, top, D, 0, H - top, 0),
        part(panel, H - top, D, -(W - panel) / 2, 0, 0),
        part(panel, H - top, D, (W - panel) / 2, 0, 0),
        part(W - 2 * panel, 0.35 * H, modesty, 0, 0.4 * H, -D / 2 + modesty / 2),
      ]
    },
  },
  wardrobe: {
    name: 'Wardrobe',
    size: { width: 1.2, depth: 0.6, height: 2 },
    ...WOOD,
    parts: ({ width: W, depth: D, height: H }) => {
      const door = Math.min(0.02, D / 4)
      const gap = Math.min(0.01, W * 0.02)
      const doorW = (W - gap) / 2
      const doorZ = D / 2 - door / 2
      return [
        part(W, H, D - door, 0, 0, -door / 2),
        part(doorW, 0.96 * H, door, -(doorW + gap) / 2, 0.02 * H, doorZ, true),
        part(doorW, 0.96 * H, door, (doorW + gap) / 2, 0.02 * H, doorZ, true),
      ]
    },
  },
  bookshelf: {
    name: 'Bookshelf',
    size: { width: 0.9, depth: 0.3, height: 1.8 },
    ...WOOD,
    parts: ({ width: W, depth: D, height: H }) => {
      const panel = Math.min(0.02, W / 6, H / 10)
      const back = Math.min(0.01, D / 4)
      const inner = W - 2 * panel
      const shelves = [1, 2, 3, 4].map((k) => part(inner, panel, D - back, 0, panel + ((H - 2 * panel) * k) / 5, back / 2))
      return [
        part(panel, H, D, -(W - panel) / 2, 0, 0),
        part(panel, H, D, (W - panel) / 2, 0, 0),
        part(inner, panel, D, 0, 0, 0),
        part(inner, panel, D, 0, H - panel, 0),
        part(inner, H - 2 * panel, back, 0, panel, -D / 2 + back / 2),
        ...shelves,
      ]
    },
  },
  counter: {
    name: 'Counter',
    size: { width: 1.8, depth: 0.6, height: 0.9 },
    color: '#e8e4dc',
    roughness: 0.6,
    parts: ({ width: W, depth: D, height: H }) => {
      const top = Math.min(0.04, 0.2 * H)
      const overhang = Math.min(0.02, D / 4)
      return [part(W, H - top, D - overhang, 0, 0, -overhang / 2), part(W, top, D, 0, H - top, 0, true)]
    },
  },
  bathtub: {
    name: 'Bathtub',
    size: { width: 1.5, depth: 0.75, height: 0.55 },
    ...PORCELAIN,
    parts: ({ width: W, depth: D, height: H }) => {
      const rim = Math.min(0.08, W / 6, D / 6)
      const floor = 0.3 * H
      return [
        part(W, floor, D, 0, 0, 0),
        part(W, H - floor, rim, 0, floor, -(D - rim) / 2),
        part(W, H - floor, rim, 0, floor, (D - rim) / 2),
        part(rim, H - floor, D - 2 * rim, -(W - rim) / 2, floor, 0),
        part(rim, H - floor, D - 2 * rim, (W - rim) / 2, floor, 0),
      ]
    },
  },
  shower: {
    name: 'Shower',
    size: { width: 0.9, depth: 0.9, height: 2 },
    ...PORCELAIN,
    parts: ({ width: W, depth: D, height: H }) => {
      const tray = Math.min(0.08, 0.1 * H)
      const pipe = Math.min(0.04, W / 6, D / 6)
      const head = Math.min(0.03, 0.05 * H)
      return [
        part(W, tray, D, 0, 0, 0),
        part(pipe, H - tray, pipe, 0, tray, -(D - pipe) / 2, true),
        part(0.25 * W, head, 0.25 * D, 0, H - head, -D / 2 + pipe + 0.125 * D, true),
      ]
    },
  },
  toilet: {
    name: 'Toilet',
    size: { width: 0.4, depth: 0.7, height: 0.8 },
    ...PORCELAIN,
    parts: ({ width: W, depth: D, height: H }) => [
      // The tank at the back, the bowl in front of it, and the seat on the bowl.
      part(W, H, 0.25 * D, 0, 0, -0.375 * D),
      part(0.8 * W, 0.45 * H, 0.75 * D, 0, 0, 0.125 * D),
      part(W, 0.06 * H, 0.75 * D, 0, 0.45 * H, 0.125 * D, true),
    ],
  },
  sink: {
    name: 'Sink',
    size: { width: 0.6, depth: 0.5, height: 0.85 },
    ...PORCELAIN,
    parts: ({ width: W, depth: D, height: H }) => {
      const basin = Math.min(0.1, 0.15 * H)
      const tap = Math.min(0.04, W / 6, D / 6)
      return [
        part(W, H - basin, D, 0, 0, 0),
        part(0.75 * W, basin, 0.6 * D, 0, H - basin, 0.1 * D, true),
        part(tap, basin, tap, 0, H - basin, -D / 2 + tap, true),
      ]
    },
  },
  fridge: {
    name: 'Fridge',
    size: { width: 0.75, depth: 0.7, height: 1.8 },
    color: '#c9ccd1',
    roughness: 0.4,
    parts: ({ width: W, depth: D, height: H }) => {
      const door = Math.min(0.05, D / 4)
      const grip = Math.min(0.02, D / 8)
      const gap = Math.min(0.01, 0.02 * H)
      const freezer = 0.3 * H
      const doorZ = D / 2 - grip - door / 2
      const gripW = Math.min(0.02, W / 10)
      const gripX = W / 2 - Math.min(0.06, W / 6)
      return [
        part(W, H, D - door - grip, 0, 0, -(door + grip) / 2),
        // The fridge door below, the freezer door above, and a handle on each.
        part(W, H - freezer - gap, door, 0, 0, doorZ),
        part(W, freezer, door, 0, H - freezer, doorZ),
        part(gripW, 0.3 * H, grip, gripX, 0.3 * H, D / 2 - grip / 2, true),
        part(gripW, 0.15 * H, grip, gripX, H - freezer + 0.05 * H, D / 2 - grip / 2, true),
      ]
    },
  },
  stove: {
    name: 'Stove',
    size: { width: 0.76, depth: 0.65, height: 0.9 },
    color: '#c9ccd1',
    roughness: 0.4,
    parts: ({ width: W, depth: D, height: H }) => {
      const back = Math.min(0.06, D / 6)
      const splash = 0.12 * H
      const hob = Math.min(0.02, 0.05 * H)
      const body = H - splash
      const ring = Math.min(0.2, 0.3 * W, 0.3 * (D - back))
      const z = (D - back) / 4
      return [
        part(W, body - hob, D, 0, 0, 0),
        part(W, splash + hob, back, 0, body - hob, -(D - back) / 2),
        // Four burners on the hob, and the oven door's handle.
        ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => part(ring, hob, ring, (sx * W) / 4, body - hob, back / 2 + sz * z, true))),
        part(0.7 * W, Math.min(0.02, 0.03 * H), Math.min(0.02, D / 20), 0, 0.7 * body, D / 2 - Math.min(0.02, D / 20) / 2, true),
      ]
    },
  },
  fireplace: {
    name: 'Fireplace',
    size: { width: 1.5, depth: 0.5, height: 1.2 },
    color: '#8a8580',
    roughness: 0.9,
    parts: ({ width: W, depth: D, height: H }) => {
      const jamb = 0.2 * W
      const mantel = Math.min(0.06, 0.1 * H)
      const lintel = 0.25 * H
      const hearth = Math.min(0.05, 0.1 * H)
      const back = Math.min(0.1, D / 4)
      return [
        // The firebox is the space between the jambs, under the lintel and in front of the back.
        part(jamb, H - mantel, D, -(W - jamb) / 2, 0, 0),
        part(jamb, H - mantel, D, (W - jamb) / 2, 0, 0),
        part(W - 2 * jamb, lintel, D, 0, H - mantel - lintel, 0),
        part(W - 2 * jamb, H - mantel - lintel, back, 0, 0, -(D - back) / 2),
        part(W - 2 * jamb, hearth, D - back, 0, 0, back / 2),
        part(W, mantel, D, 0, H - mantel, 0, true),
      ]
    },
  },
  baseCabinet: cabinet('baseCabinet', 'Base cabinet', { width: 0.6, depth: 0.6, height: 0.9 }),
  wallCabinet: cabinet('wallCabinet', 'Wall cabinet', { width: 0.6, depth: 0.35, height: 0.72 }, 1.45),
  tallCabinet: cabinet('tallCabinet', 'Tall cabinet', { width: 0.6, depth: 0.6, height: 2.1 }),
}

export function createObject(kind: ObjectKind, position: Vec2): PlacedObject {
  const { size, color, roughness, cabinet, elevation } = LIBRARY[kind]
  return {
    id: crypto.randomUUID(),
    kind,
    position,
    rotation: 0,
    size: { ...size },
    material: { color, roughness, metalness: 0, textureId: null, pattern: null, tileSize: 1 },
    ...(cabinet && { cabinet: { ...cabinet } }),
    ...(elevation !== undefined && { elevation }),
  }
}

/**
 * The blocks that make up a library piece, with y measured from its own underside.
 * An imported model has none: its file is drawn instead.
 */
export const objectParts = (o: Pick<PlacedObject, 'kind' | 'size' | 'cabinet'>): Part[] =>
  o.kind === 'model' ? [] : LIBRARY[o.kind].parts(o.size, o.cabinet)

/** Each dimension of an object stays between these, in metres. */
export const SIZE_LIMITS = { min: 0.1, max: 10 }

/** The object with `patch` applied, its size kept within limits and its rotation within 0-360. */
export function resizeObject(o: PlacedObject, patch: Partial<PlacedObject>): PlacedObject {
  const next = { ...o, ...patch }
  const clamp = (v: number) => Math.min(SIZE_LIMITS.max, Math.max(SIZE_LIMITS.min, v))
  return {
    ...next,
    size: { width: clamp(next.size.width), depth: clamp(next.size.depth), height: clamp(next.size.height) },
    rotation: ((next.rotation % 360) + 360) % 360,
  }
}

/** Move objects with the plan, e.g. after recalibration. Furniture keeps its real size. */
export function scaleObjects(objects: PlacedObject[], factor: number): PlacedObject[] {
  return objects.map((o) => ({ ...o, position: { x: o.position.x * factor, z: o.position.z * factor } }))
}

/** A copy of the piece, half a metre away so it doesn't hide the original. */
export function duplicateObject(o: PlacedObject): PlacedObject {
  return {
    ...o,
    id: crypto.randomUUID(),
    position: { x: o.position.x + 0.5, z: o.position.z + 0.5 },
    size: { ...o.size },
    material: { ...o.material },
    ...(o.cabinet && { cabinet: { ...o.cabinet } }),
  }
}

// ---- Imported 3D model files ----

export type ModelFormat = 'glb' | 'gltf' | 'obj'

/** An imported model file. `naturalSize` is its bounding box in the file's own units. */
export interface ModelInfo {
  name: string
  format: ModelFormat
  naturalSize: Size3
}

/** The format of a model file, from its extension, or null if it isn't one we read. */
export function modelFormat(filename: string): ModelFormat | null {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase()
  return ext === 'glb' || ext === 'gltf' || ext === 'obj' ? ext : null
}

/**
 * The size to give a newly imported model. glTF files are in metres, so a plausible
 * size is kept. Anything absurd (say, modelled in millimetres) is scaled so its
 * longest side is 1 m, keeping its proportions.
 */
export function fitSize(natural: Size3): Size3 {
  const longest = Math.max(natural.width, natural.depth, natural.height)
  if (longest >= 0.05 && longest <= 20) return { ...natural }
  return { width: natural.width / longest, depth: natural.depth / longest, height: natural.height / longest }
}

/** Set one dimension and scale the other two by the same ratio. */
export function resizeProportional(size: Size3, dimension: keyof Size3, value: number): Size3 {
  const k = value / size[dimension]
  return { width: size.width * k, depth: size.depth * k, height: size.height * k, [dimension]: value }
}

export function createModelObject(modelId: string, size: Size3, position: Vec2): PlacedObject {
  return {
    id: crypto.randomUUID(),
    kind: 'model',
    modelId,
    position,
    rotation: 0,
    size: { ...size },
    // Used by .obj models, which carry no materials of their own.
    material: { color: '#c8c4bc', roughness: 0.8, metalness: 0, textureId: null, pattern: null, tileSize: 1 },
  }
}
