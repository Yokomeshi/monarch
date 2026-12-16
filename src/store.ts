import { create } from 'zustand'
import type { Units } from './units'
import { metresPerPixel, type Px } from './plan/geometry'
import {
  closestPointOnSegment, distance, moveEnds, scaleWalls, slideWalls, wallsFromChain, WALL_DEFAULTS, type Vec2, type Wall, type WallEnd, type WallProps,
} from './model/walls'

import { parseProject, PROJECT_VERSION, usedTextureIds, type ProjectFile } from './project'
import { ROOM_DEFAULTS, type Material, type RoomMaterials } from './model/materials'
import { editOpening, openingAt, scaleOpenings, type Opening } from './model/openings'
import {
  createModelObject, createObject, duplicateObject, fitSize, resizeObject, scaleObjects, type ModelInfo, type ObjectKind,
  type PlacedObject,
} from './model/objects'
import { inspectModelFile } from './model3d'
import { DEFAULT_SUN, type SunSettings } from './model/sun'
import { createLight, scaleLights, type CeilingLight } from './model/lights'
import { DEFAULT_RATES, type CostKey, type CostRates } from './model/cost'
import { detectPlan } from './plan/detectWalls'
import { cropPng, readRaster } from './plan/readRaster'
import { bridgeWalls, cropSquare, gapMark, gapSuggestions, markGap, MIN_CONFIDENCE, openingGaps, openingsFromGaps, type GapSuggestion } from './plan/suggestOpenings'
import { askJev, JevError } from './ai/jevClient'
import { gapQuestion, parseGapAnswer } from './ai/jevOpenings'
import { detectOptions, thinWalls, toWalls } from './plan/suggestWalls'

export interface Texture {
  url: string
  name: string
}

export interface Plan {
  url: string
  name: string
  widthPx: number
  heightPx: number
  metresPerPx: number
  calibrated: boolean
}

export type Tool = 'none' | 'calibrate' | 'wall' | 'door' | 'window' | 'object' | 'light' | 'walk'

/** Nothing selected. Spread before setting one selection, so the kinds replace each other. */
const NO_SELECTION = { selectedWallId: null, selectedRoomId: null, selectedOpeningId: null, selectedObjectId: null, selectedLightId: null, alsoSelected: [] as string[] }
export type ViewMode = '3d' | 'top'

/** What undo and redo restore: the model itself, not the view, the plan image or the selection. */
const MODEL_KEYS = ['walls', 'openings', 'objects', 'lights', 'roomDefaults', 'roomMaterials'] as const
type Snapshot = Pick<State, (typeof MODEL_KEYS)[number]>
const snapshot = (s: State) => Object.fromEntries(MODEL_KEYS.map((k) => [k, s[k]])) as Snapshot

/** Changes closer together than this, in milliseconds, are one step to undo: a slider or a piece being dragged. */
export const UNDO_PAUSE = 400
/** How many steps back undo can go. */
export const UNDO_LIMIT = 100

/** How far beside a suggested wall, in metres, a click still marks an opening on it. */
const MARK_REACH = 0.25

/** No walls or gaps on offer. */
const NO_SUGGESTION = { suggestedWalls: null, suggestedGaps: [], suggestionClick: 'edit' as const, identifying: 'idle' as const }

// Before calibration the plan is shown 20 m wide so it fits the default view.
const UNCALIBRATED_WIDTH_M = 20

interface State {
  units: Units
  viewMode: ViewMode
  /** Bumped to ask the camera to frame the plan, or `frameExtent` when there is one. */
  frameRequest: number
  /** Where a walk begins and which way it faces, when something other than the Walk button starts it. A new object for each request. */
  walkStart: { x: number; z: number; yaw: number } | null
  /** What the camera frames instead of the plan: the model's own extent, in world metres, centred on (x, z). */
  frameExtent: { x: number; z: number; width: number; depth: number } | null
  /** Earlier states of the model, oldest first, for undo; and undone states, next first, for redo. */
  past: Snapshot[]
  future: Snapshot[]
  /** Bumped when the history is wiped, so the wipe itself is not recorded as a step. */
  historyEpoch: number
  /** A picture to save: the current view, or a 360° panorama from the camera. A new object for each request. */
  captureRequest: { kind: 'image' | 'panorama' } | null
  tool: Tool
  plan: Plan | null
  /** Points being picked while calibrating, in plan pixels (0-2). */
  calibrationPoints: Px[]
  /** Where the second calibration point would go: the end of the line that follows the pointer. */
  calibrationPreview: Px | null
  /** The span the current scale was set from, kept on screen as a check. */
  calibrationLine: [Px, Px] | null
  walls: Wall[]
  /** Walls detected in the plan image, waiting to be added or discarded. Null when there is no suggestion. */
  suggestedWalls: Wall[] | null
  /** Gaps in the suggested walls: doors and windows, once identified. */
  suggestedGaps: GapSuggestion[]
  /**
   * What a click on the suggestion does. 'edit': a wall is removed, a gap changes kind.
   * 'door' or 'window': that opening is marked where the click lands.
   */
  suggestionClick: 'edit' | 'door' | 'window'
  /** 'busy' while the gaps are being identified; a message if that failed. */
  identifying: 'idle' | 'busy' | { error: string; needsPassword: boolean }
  /** The hosted app's shared access password for the door and window service. Kept in this browser. */
  accessPassword: string
  /** Doors and windows, each attached to a wall. */
  openings: Opening[]
  /** Height and thickness given to newly drawn walls. */
  wallDefaults: WallProps
  selectedWallId: string | null
  selectedRoomId: string | null
  selectedOpeningId: string | null
  /** Furniture and other placed objects. */
  objects: PlacedObject[]
  selectedObjectId: string | null
  /** Walls and furniture selected along with the wall or piece above, by Shift-click. */
  alsoSelected: string[]
  /** The library piece the furniture tool will place, unless a model is chosen. */
  placingKind: ObjectKind
  /** The imported model the furniture tool will place, if any. */
  placingModelId: string | null
  /** Imported 3D model files, by id. `url` is a blob: URL, or a data: URL after opening a project. */
  models: Record<string, ModelInfo & { url: string }>
  /** The last attempt to place a door or window found no room for it. */
  placementFailed: boolean
  /** Floor and ceiling materials for rooms without their own. */
  roomDefaults: RoomMaterials
  /** Rooms whose materials differ from the defaults, by room id. */
  roomMaterials: Record<string, RoomMaterials>
  /** The sun study: where and when the sun is, for light and shadows. */
  sun: SunSettings
  /** Ceiling lights. */
  lights: CeilingLight[]
  selectedLightId: string | null
  /** Unit rates for the cost estimate. */
  costRates: CostRates
  showFloors: boolean
  showCeilings: boolean
  /** Draw walls cut off low, so the rooms can be seen into. Display only. */
  cutaway: boolean
  /** Uploaded photo textures, by id. */
  textures: Record<string, Texture>
  /** Corners of the wall chain being drawn, in world metres. */
  draft: Vec2[]

  setUnits: (units: Units) => void
  setViewMode: (mode: ViewMode) => void
  requestFrame: () => void
  /** Stand at `position` at eye height, facing `lookAt`: starts a walk there, or moves one that is under way. */
  walkFrom: (position: Vec2, lookAt: Vec2) => void
  /** Ask the camera to frame the walls and furniture, wherever they are. Does nothing while there are none. */
  frameModel: () => void
  requestCapture: (kind: 'image' | 'panorama') => void
  undo: () => void
  redo: () => void
  setTool: (tool: Tool) => void
  loadPlan: (file: File) => Promise<void>
  /** Put a plan image under the model, already scaled, so the walls can be checked against the drawing. */
  showPlan: (plan: Plan) => void
  addCalibrationPoint: (p: Px) => void
  setCalibrationPreview: (p: Px | null) => void
  applyCalibration: (metres: number) => void
  addDraftPoint: (p: Vec2) => void
  removeDraftPoint: () => void
  /** Turn the draft into walls. `close` adds a segment back to the first corner. */
  finishDraft: (close?: boolean) => void
  clearWalls: () => void
  /** Find the walls drawn on the plan and offer them as a suggestion. */
  suggestWalls: () => Promise<void>
  /** Ask the model what each gap in the suggested walls is. Sends a small image of each gap to the service. */
  identifyGaps: () => Promise<void>
  /** Add the suggested walls to the model, with a door or window for each gap identified as one. */
  acceptSuggestedWalls: () => void
  discardSuggestedWalls: () => void
  /** Drop one wall, and its gaps, from the suggestion. */
  removeSuggestedWall: (id: string) => void
  setSuggestionClick: (mode: State['suggestionClick']) => void
  /**
   * Mark a door or window by hand (as `suggestionClick` says) at a point of the suggestion: on a wall,
   * on an existing gap, or in the space between two walls that line up, which are then joined.
   */
  markSuggestion: (at: Vec2, wallId?: string, gapIndex?: number) => void
  /** Drop the thin walls from the suggestion, leaving the heavy outer shell. */
  keepThickSuggestedWalls: () => void
  /** Set by hand what a suggested gap is: each call moves on through door, window, plain wall. */
  cycleSuggestedGap: (index: number) => void
  setAccessPassword: (password: string) => void
  selectWall: (id: string | null) => void
  /** Shift-click: adds a wall or a piece of furniture to the selection, or takes it out again. */
  toggleSelected: (id: string) => void
  /** Removes everything selected, as one step to undo. */
  deleteSelected: () => void
  updateWall: (id: string, props: Partial<Omit<Wall, 'id'>>) => void
  /** Slide a wall. Joined walls stretch with it. Does nothing if that would squash a wall. */
  slideWall: (id: string, dx: number, dz: number) => void
  /** Move wall ends, such as a corner and every wall meeting there, to one point. Does nothing if that would squash a wall. */
  moveWallEnds: (ends: WallEnd[], to: Vec2) => void
  deleteWall: (id: string) => void
  setWallDefaults: (props: Partial<WallProps>) => void
  applyDefaultsToAll: () => void
  /**
   * With the door or window tool: place one on the wall at `position` metres from its
   * start, then select it and end the tool. False if it doesn't fit there.
   */
  placeOpening: (wallId: string, position: number) => boolean
  selectOpening: (id: string | null) => void
  /** Change an opening. Ignored if the result would run into another opening. */
  updateOpening: (id: string, patch: Partial<Opening>) => void
  deleteOpening: (id: string) => void
  /** Arm the furniture tool: the next click on the ground places this piece. */
  startPlacingObject: (kind: ObjectKind) => void
  /** Read a 3D model file, then arm the furniture tool with it. Throws if the file can't be used. */
  importModel: (file: File) => Promise<void>
  /** Arm the furniture tool with an already imported model. */
  startPlacingModel: (id: string) => void
  /** With the furniture tool: place the piece, select it and end the tool. */
  placeObject: (position: Vec2) => void
  selectObject: (id: string | null) => void
  updateObject: (id: string, patch: Partial<PlacedObject>) => void
  deleteObject: (id: string) => void
  /** Copy a piece and select the copy. */
  duplicateObject: (id: string) => void
  selectRoom: (id: string | null) => void
  setRoomMaterial: (id: string, part: keyof RoomMaterials, material: Material) => void
  /** Give every room this room's floor and ceiling. */
  applyRoomToAll: (id: string) => void
  setSun: (patch: Partial<SunSettings>) => void
  /** With the light tool: place a ceiling light, select it and end the tool. */
  placeLight: (position: Vec2) => void
  selectLight: (id: string | null) => void
  updateLight: (id: string, patch: Partial<CeilingLight>) => void
  deleteLight: (id: string) => void
  setCostRate: (key: CostKey, rate: number) => void
  setShowFloors: (show: boolean) => void
  setShowCeilings: (show: boolean) => void
  setCutaway: (on: boolean) => void
  /** Load an image as a texture and return its id. */
  addTexture: (file: File) => Promise<string>
  /** Register an already-known image URL (data or blob) as a texture and return its id. */
  addTextureUrl: (url: string, name: string) => string
  /** The whole project as the text of a project file. */
  saveProject: () => Promise<string>
  /** Replace the project with a saved one. Throws, changing nothing, if the file is invalid. */
  loadProject: (text: string) => void
}

/** Image URLs are blob: URLs after an upload and data: URLs after opening a project. */
async function toDataUrl(url: string): Promise<string> {
  if (url.startsWith('data:')) return url
  const blob = await (await fetch(url)).blob()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // btoa takes a binary string; build it in chunks to stay within argument limits.
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`
}

function revoke(url: string) {
  if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}

const PASSWORD_KEY = 'monarch.accessPassword'

function savedPassword(): string {
  try {
    return localStorage.getItem(PASSWORD_KEY) ?? ''
  } catch {
    return '' // no storage (tests, or blocked by the browser)
  }
}

export const useStore = create<State>()((set, get) => ({
  units: 'metric',
  viewMode: '3d',
  frameRequest: 0,
  frameExtent: null,
  walkStart: null,
  captureRequest: null,
  past: [],
  future: [],
  historyEpoch: 0,
  tool: 'none',
  plan: null,
  calibrationPoints: [],
  calibrationPreview: null,
  calibrationLine: null,
  walls: [],
  ...NO_SUGGESTION,
  accessPassword: savedPassword(),
  openings: [],
  wallDefaults: { ...WALL_DEFAULTS },
  selectedWallId: null,
  selectedRoomId: null,
  selectedOpeningId: null,
  objects: [],
  selectedObjectId: null,
  alsoSelected: [],
  placingKind: 'bed',
  placingModelId: null,
  models: {},
  placementFailed: false,
  roomDefaults: { ...ROOM_DEFAULTS },
  roomMaterials: {},
  sun: { ...DEFAULT_SUN },
  lights: [],
  selectedLightId: null,
  costRates: { ...DEFAULT_RATES },
  showFloors: true,
  showCeilings: false,
  cutaway: false,
  textures: {},
  draft: [],

  setUnits: (units) => set({ units }),
  setViewMode: (viewMode) => set((s) => ({ viewMode, frameRequest: s.frameRequest + 1 })),
  requestFrame: () => set((s) => ({ frameExtent: null, frameRequest: s.frameRequest + 1 })),
  walkFrom: (position, lookAt) => {
    if (get().tool !== 'walk') get().setTool('walk')
    // The walk camera looks along -z when its yaw is 0, and turns counter-clockwise seen from above.
    set({ walkStart: { ...position, yaw: Math.atan2(position.x - lookAt.x, position.z - lookAt.z) } })
  },
  frameModel: () => {
    const { walls, objects, frameRequest } = get()
    const points = [...walls.flatMap((w) => [w.start, w.end]), ...objects.map((o) => o.position)]
    if (points.length === 0) return
    const [xs, zs] = [points.map((p) => p.x), points.map((p) => p.z)]
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    // A metre of margin, and never so close that a single piece fills the view.
    const frameExtent = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, width: Math.max(x1 - x0, 2) + 1, depth: Math.max(z1 - z0, 2) + 1 }
    set({ frameExtent, frameRequest: frameRequest + 1 })
  },
  requestCapture: (kind) => set({ captureRequest: { kind } }),

  undo: () => {
    const { past, future } = get()
    if (past.length === 0) return
    restore({ ...past[past.length - 1], past: past.slice(0, -1), future: [snapshot(get()), ...future] })
  },

  redo: () => {
    const { past, future } = get()
    if (future.length === 0) return
    restore({ ...future[0], past: [...past, snapshot(get())], future: future.slice(1) })
  },

  setTool: (tool) => {
    // Leaving the wall tool keeps what was drawn so far.
    if (get().tool === 'wall') get().finishDraft()
    const keep = tool === 'none'
    set({ tool, calibrationPoints: [], calibrationPreview: null, placementFailed: false, ...(keep ? {} : NO_SELECTION) })
  },

  loadPlan: async (file) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.src = url
    try {
      await img.decode()
    } catch (err) {
      URL.revokeObjectURL(url)
      throw err
    }
    const previous = get().plan
    if (previous) URL.revokeObjectURL(previous.url)
    set((s) => ({
      plan: {
        url,
        name: file.name,
        widthPx: img.naturalWidth,
        heightPx: img.naturalHeight,
        metresPerPx: UNCALIBRATED_WIDTH_M / img.naturalWidth,
        calibrated: false,
      },
      tool: 'none',
      calibrationPoints: [],
      calibrationLine: null,
      draft: [],
      ...NO_SUGGESTION,
      frameExtent: null,
      frameRequest: s.frameRequest + 1,
    }))
  },

  showPlan: (plan) => {
    const previous = get().plan
    if (previous && previous.url !== plan.url) revoke(previous.url)
    set((s) => ({
      plan,
      calibrationPoints: [],
      calibrationPreview: null,
      calibrationLine: null,
      ...NO_SUGGESTION,
      frameExtent: null,
      frameRequest: s.frameRequest + 1,
    }))
  },

  addCalibrationPoint: (p) => {
    const points = get().calibrationPoints
    if (points.length < 2) set({ calibrationPoints: [...points, p], calibrationPreview: null })
  },

  setCalibrationPreview: (calibrationPreview) => set({ calibrationPreview }),

  applyCalibration: (metres) => {
    const { plan, calibrationPoints, walls } = get()
    if (!plan || calibrationPoints.length !== 2) return
    const [a, b] = calibrationPoints
    const newScale = metresPerPixel(a, b, metres)
    set((s) => ({
      plan: { ...plan, metresPerPx: newScale, calibrated: true },
      // Walls traced over the plan stay on the drawing.
      walls: scaleWalls(walls, newScale / plan.metresPerPx),
      ...NO_SUGGESTION, // found at the old scale
      openings: scaleOpenings(s.openings, newScale / plan.metresPerPx),
      objects: scaleObjects(s.objects, newScale / plan.metresPerPx),
      lights: scaleLights(s.lights, newScale / plan.metresPerPx),
      // Earlier states were at the old scale and would no longer sit on the plan.
      ...noHistory(s),
      tool: 'none',
      calibrationPoints: [],
      calibrationLine: [a, b],
      frameExtent: null,
      frameRequest: s.frameRequest + 1,
    }))
  },

  addDraftPoint: (p) => set((s) => ({ draft: [...s.draft, p] })),
  removeDraftPoint: () => set((s) => ({ draft: s.draft.slice(0, -1) })),

  finishDraft: (close = false) => {
    const { draft } = get()
    const chain = close && draft.length > 2 ? [...draft, draft[0]] : draft
    // No wall to add: leave the walls as they are, so this is not a step to undo.
    if (chain.length < 2) {
      if (draft.length) set({ draft: [] })
      return
    }
    set((s) => ({ walls: [...s.walls, ...wallsFromChain(chain, s.wallDefaults)], draft: [] }))
  },

  clearWalls: () => set({ walls: [], openings: [], draft: [], selectedWallId: null, selectedOpeningId: null }),

  suggestWalls: async () => {
    const { plan, wallDefaults } = get()
    if (!plan) return
    const { raster, scale } = await readRaster(plan.url)
    // The raster may be a shrunken copy of the plan: describe it as its own plan covering the same ground.
    const frame = { widthPx: raster.width, heightPx: raster.height, metresPerPx: plan.metresPerPx / scale }
    const detected = detectPlan(raster, detectOptions(frame.metresPerPx))
    if (get().plan !== plan) return
    const suggestedWalls = toWalls(detected.walls, frame, wallDefaults)
    const gaps = openingGaps(detected.gaps, frame.metresPerPx)
    set({
      ...NO_SUGGESTION,
      suggestedWalls,
      // The crop is found on the raster and cut from the full image.
      suggestedGaps: gapSuggestions(gaps, suggestedWalls, frame.metresPerPx).map((suggestion, i) => {
        const wall = detected.walls[gaps[i].wall]
        const { x, y, size } = cropSquare(gaps[i], wall, frame.metresPerPx)
        const mark = gapMark(gaps[i], wall)
        return {
          ...suggestion,
          crop: {
            square: { x: x / scale, y: y / scale, size: size / scale },
            mark: { x: mark.x / scale, y: mark.y / scale, width: mark.width / scale, height: mark.height / scale },
          },
        }
      }),
    })
  },

  identifyGaps: async () => {
    const { plan, suggestedGaps, accessPassword } = get()
    // Gaps already set, by an earlier answer or by hand, are left alone; a gap marked by hand has no picture to send.
    const ask = (gap: GapSuggestion) => gap.kind === null && gap.crop !== undefined
    if (!plan || !suggestedGaps.some(ask)) return
    set({ identifying: 'busy' })
    try {
      const answers = await Promise.all(
        suggestedGaps.map(async (gap) =>
          ask(gap) ? parseGapAnswer(await askJev(gapQuestion(await cropPng(plan.url, gap.crop!)), accessPassword)) : null,
        ),
      )
      if (get().suggestedGaps !== suggestedGaps) return // discarded or redone meanwhile
      if (answers.every((a, i) => a === null || !ask(suggestedGaps[i]))) throw new Error("Jev's replies could not be read")
      set({
        identifying: 'idle',
        // A reply that can't be read leaves its gap unidentified.
        suggestedGaps: suggestedGaps.map((gap, i) => ({ ...gap, ...(answers[i] ?? {}) })),
      })
    } catch (err) {
      if (get().suggestedGaps !== suggestedGaps) return
      const needsPassword = err instanceof JevError && err.status === 401
      set({ identifying: { error: err instanceof Error ? err.message : String(err), needsPassword } })
    }
  },

  acceptSuggestedWalls: () =>
    set((s) => {
      const walls = s.suggestedWalls ?? []
      return {
        walls: [...s.walls, ...walls],
        openings: [...s.openings, ...openingsFromGaps(s.suggestedGaps, walls)],
        ...NO_SUGGESTION,
      }
    }),

  discardSuggestedWalls: () => set(NO_SUGGESTION),

  removeSuggestedWall: (id) =>
    set((s) => {
      const keep = s.suggestedGaps.map((gap) => gap.wallId !== id)
      return {
        suggestedWalls: s.suggestedWalls && s.suggestedWalls.filter((w) => w.id !== id),
        suggestedGaps: s.suggestedGaps.filter((_, i) => keep[i]),
      }
    }),

  setSuggestionClick: (suggestionClick) => set({ suggestionClick }),

  markSuggestion: (at, wallId, gapIndex) => {
    const { suggestedWalls: walls, suggestedGaps: gaps, suggestionClick: kind } = get()
    if (!walls || kind === 'edit') return
    if (gapIndex !== undefined) {
      set({ suggestedGaps: gaps.map((gap, i) => (i === gapIndex ? { ...gap, kind, confidence: 1 } : gap)) })
      return
    }
    // A click that lands just beside a thin wall is meant for that wall, unless it is in a doorway between two.
    const near = () =>
      walls.find((w) => distance(at, closestPointOnSegment(at, w.start, w.end)) <= w.thickness / 2 + MARK_REACH)?.id
    const onWall = wallId ?? (bridgeWalls(walls, gaps, at, kind) ? undefined : near())
    const marked = onWall ? markGap(walls, gaps, onWall, at, kind) : bridgeWalls(walls, gaps, at, kind)
    if (marked) set({ suggestedWalls: marked.walls, suggestedGaps: marked.gaps })
  },

  keepThickSuggestedWalls: () => thinWalls(get().suggestedWalls ?? []).forEach((w) => get().removeSuggestedWall(w.id)),

  cycleSuggestedGap: (index) =>
    set((s) => ({
      suggestedGaps: s.suggestedGaps.map((gap, i) => {
        if (i !== index) return gap
        // What the gap would become now decides what comes next. The user's word is certain.
        const now = gap.confidence >= MIN_CONFIDENCE ? gap.kind : null
        const kind = now === 'door' || now === 'opening' ? 'window' : now === 'window' ? 'none' : 'door'
        return { ...gap, kind, confidence: 1 }
      }),
    })),

  setAccessPassword: (accessPassword) => {
    set({ accessPassword })
    try {
      localStorage.setItem(PASSWORD_KEY, accessPassword)
    } catch {
      // Storage can be blocked; the password then lasts until the page is closed.
    }
  },

  selectWall: (selectedWallId) => set({ ...NO_SELECTION, selectedWallId }),

  toggleSelected: (id) =>
    set((s) => {
      const only = (one: string) => ({ ...NO_SELECTION, ...(s.walls.some((w) => w.id === one) ? { selectedWallId: one } : { selectedObjectId: one }) })
      const first = s.selectedWallId ?? s.selectedObjectId
      if (!first) return only(id)
      if (id !== first) return { alsoSelected: s.alsoSelected.includes(id) ? s.alsoSelected.filter((a) => a !== id) : [...s.alsoSelected, id] }
      // The first one selected is taken out: the next takes its place.
      const [next, ...rest] = s.alsoSelected
      return next ? { ...only(next), alsoSelected: rest } : NO_SELECTION
    }),

  deleteSelected: () =>
    set((s) => {
      const gone = new Set([s.selectedWallId, s.selectedObjectId, ...s.alsoSelected])
      return {
        walls: s.walls.filter((w) => !gone.has(w.id)),
        openings: s.openings.filter((o) => !gone.has(o.wallId)),
        objects: s.objects.filter((o) => !gone.has(o.id)),
        ...NO_SELECTION,
      }
    }),

  placeOpening: (wallId, position) => {
    const { walls, openings, tool } = get()
    const wall = walls.find((w) => w.id === wallId)
    if (!wall || (tool !== 'door' && tool !== 'window')) return false
    const opening = openingAt(wall, openings, tool, position)
    if (!opening) {
      set({ placementFailed: true })
      return false
    }
    set({
      openings: [...openings, opening],
      tool: 'none',
      placementFailed: false,
      ...NO_SELECTION,
      selectedOpeningId: opening.id,
    })
    return true
  },

  selectOpening: (selectedOpeningId) => set({ ...NO_SELECTION, selectedOpeningId }),

  updateOpening: (id, patch) => {
    const { walls, openings } = get()
    const opening = openings.find((o) => o.id === id)
    const wall = opening && walls.find((w) => w.id === opening.wallId)
    const edited = wall && editOpening(opening, patch, wall, openings)
    if (edited) set({ openings: openings.map((o) => (o.id === id ? edited : o)) })
  },

  deleteOpening: (id) =>
    set((s) => ({
      openings: s.openings.filter((o) => o.id !== id),
      selectedOpeningId: s.selectedOpeningId === id ? null : s.selectedOpeningId,
    })),

  startPlacingObject: (placingKind) => {
    get().setTool('object')
    set({ placingKind, placingModelId: null })
  },

  importModel: async (file) => {
    const { url, format, naturalSize } = await inspectModelFile(file)
    const id = crypto.randomUUID()
    set((s) => ({ models: { ...s.models, [id]: { url, name: file.name, format, naturalSize } } }))
    get().startPlacingModel(id)
  },

  startPlacingModel: (placingModelId) => {
    get().setTool('object')
    set({ placingModelId })
  },

  placeObject: (position) => {
    const { tool, placingKind, placingModelId, models, objects } = get()
    if (tool !== 'object') return
    const model = placingModelId && models[placingModelId]
    const object = model
      ? createModelObject(placingModelId, fitSize(model.naturalSize), position)
      : createObject(placingKind, position)
    set({ objects: [...objects, object], tool: 'none', ...NO_SELECTION, selectedObjectId: object.id })
  },

  selectObject: (selectedObjectId) => set({ ...NO_SELECTION, selectedObjectId }),

  updateObject: (id, patch) =>
    set((s) => ({ objects: s.objects.map((o) => (o.id === id ? resizeObject(o, patch) : o)) })),

  deleteObject: (id) =>
    set((s) => ({
      objects: s.objects.filter((o) => o.id !== id),
      selectedObjectId: s.selectedObjectId === id ? null : s.selectedObjectId,
      alsoSelected: s.alsoSelected.filter((a) => a !== id),
    })),

  duplicateObject: (id) => {
    const original = get().objects.find((o) => o.id === id)
    if (!original) return
    const copy = duplicateObject(original)
    set((s) => ({ objects: [...s.objects, copy], ...NO_SELECTION, selectedObjectId: copy.id }))
  },

  selectRoom: (selectedRoomId) => set({ ...NO_SELECTION, selectedRoomId }),

  setRoomMaterial: (id, part, material) =>
    set((s) => ({
      roomMaterials: { ...s.roomMaterials, [id]: { ...(s.roomMaterials[id] ?? s.roomDefaults), [part]: material } },
    })),

  applyRoomToAll: (id) =>
    set((s) => ({ roomDefaults: s.roomMaterials[id] ?? s.roomDefaults, roomMaterials: {} })),

  setSun: (patch) => set((s) => ({ sun: { ...s.sun, ...patch } })),

  placeLight: (position) => {
    if (get().tool !== 'light') return
    const light = createLight(position)
    set((s) => ({ lights: [...s.lights, light], tool: 'none', ...NO_SELECTION, selectedLightId: light.id }))
  },

  selectLight: (selectedLightId) => set({ ...NO_SELECTION, selectedLightId }),

  updateLight: (id, patch) => set((s) => ({ lights: s.lights.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),

  deleteLight: (id) =>
    set((s) => ({
      lights: s.lights.filter((l) => l.id !== id),
      selectedLightId: s.selectedLightId === id ? null : s.selectedLightId,
    })),
  setCostRate: (key, rate) => set((s) => ({ costRates: { ...s.costRates, [key]: rate } })),

  setShowFloors: (showFloors) => set({ showFloors }),
  setShowCeilings: (showCeilings) => set({ showCeilings }),
  setCutaway: (cutaway) => set({ cutaway }),

  updateWall: (id, props) => {
    const current = get().walls.find((w) => w.id === id)
    if (!current) return
    const next = { ...current, ...props }
    if ((props.start !== undefined || props.end !== undefined) && distance(next.start, next.end) < 0.05) return
    set((s) => ({ walls: s.walls.map((w) => (w.id === id ? next : w)) }))
  },

  slideWall: (id, dx, dz) => {
    const walls = slideWalls(get().walls, id, dx, dz)
    if (typeof walls !== 'string') set({ walls })
  },

  moveWallEnds: (ends, to) => {
    const walls = moveEnds(get().walls, ends, to)
    if (walls) set({ walls })
  },

  deleteWall: (id) =>
    set((s) => ({
      walls: s.walls.filter((w) => w.id !== id),
      openings: s.openings.filter((o) => o.wallId !== id),
      selectedOpeningId: s.openings.some((o) => o.id === s.selectedOpeningId && o.wallId === id)
        ? null
        : s.selectedOpeningId,
      selectedWallId: s.selectedWallId === id ? null : s.selectedWallId,
      alsoSelected: s.alsoSelected.filter((a) => a !== id),
    })),

  setWallDefaults: (props) => set((s) => ({ wallDefaults: { ...s.wallDefaults, ...props } })),

  applyDefaultsToAll: () =>
    set((s) => ({ walls: s.walls.map((w) => ({ ...w, ...s.wallDefaults })) })),

  addTexture: async (file) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.src = url
    try {
      await img.decode()
    } catch (err) {
      URL.revokeObjectURL(url)
      throw err
    }
    return get().addTextureUrl(url, file.name)
  },

  addTextureUrl: (url, name) => {
    if (!url.startsWith('data:image/') && !url.startsWith('blob:')) {
      throw new Error('Texture URL must be a data:image/… or blob: URL.')
    }
    // Same URL → same id, so re-applying a photo finish does not orphan textures.
    const existing = Object.entries(get().textures).find(([, t]) => t.url === url)
    if (existing) return existing[0]
    const id = crypto.randomUUID()
    set((s) => ({ textures: { ...s.textures, [id]: { url, name } } }))
    return id
  },

  saveProject: async () => {
    const { units, plan, calibrationLine, walls, openings, objects, sun, lights, costRates, wallDefaults, textures, roomDefaults, roomMaterials } =
      get()
    const rooms = { defaults: roomDefaults, materials: roomMaterials }
    const file: ProjectFile = {
      app: 'monarch',
      version: PROJECT_VERSION,
      units,
      plan: plan && {
        name: plan.name,
        widthPx: plan.widthPx,
        heightPx: plan.heightPx,
        metresPerPx: plan.metresPerPx,
        calibrated: plan.calibrated,
        calibrationLine,
        image: await toDataUrl(plan.url),
      },
      walls,
      openings,
      objects,
      // Null prototype so a texture/model id of "__proto__" is stored as a key, not a prototype setter.
      models: Object.create(null),
      sun,
      lights,
      costRates,
      wallDefaults,
      rooms,
      textures: Object.create(null),
    }
    for (const id of new Set(objects.map((o) => o.modelId))) {
      const m = id && get().models[id]
      if (m) file.models[id] = { name: m.name, format: m.format, naturalSize: m.naturalSize, data: await toDataUrl(m.url) }
    }
    for (const id of usedTextureIds(walls, wallDefaults, rooms, objects)) {
      const t = textures[id]
      if (t) file.textures[id] = { name: t.name, image: await toDataUrl(t.url) }
    }
    return JSON.stringify(file)
  },

  loadProject: (text) => {
    const file = parseProject(text)
    const old = get()
    if (old.plan) revoke(old.plan.url)
    Object.values(old.textures).forEach((t) => revoke(t.url))
    Object.values(old.models).forEach((m) => revoke(m.url))
    set((s) => ({
      ...noHistory(s),
      units: file.units,
      plan: file.plan && {
        url: file.plan.image,
        name: file.plan.name,
        widthPx: file.plan.widthPx,
        heightPx: file.plan.heightPx,
        metresPerPx: file.plan.metresPerPx,
        calibrated: file.plan.calibrated,
      },
      calibrationLine: file.plan?.calibrationLine ?? null,
      calibrationPoints: [],
      walls: file.walls,
      ...NO_SUGGESTION,
      openings: file.openings,
      objects: file.objects,
      models: Object.fromEntries(
        Object.entries(file.models).map(([id, { data, ...info }]) => [id, { ...info, url: data }]),
      ),
      placingModelId: null,
      sun: file.sun,
      lights: file.lights,
      costRates: file.costRates,
      wallDefaults: file.wallDefaults,
      roomDefaults: file.rooms.defaults,
      roomMaterials: file.rooms.materials,
      ...NO_SELECTION,
      textures: Object.fromEntries(
        Object.entries(file.textures).map(([id, t]) => [id, { url: t.image, name: t.name }]),
      ),
      selectedWallId: null,
      draft: [],
      tool: 'none',
      frameExtent: null,
      frameRequest: s.frameRequest + 1,
    }))
  },
}))

/** An empty history. */
function noHistory(s: State) {
  return { past: [], future: [], historyEpoch: s.historyEpoch + 1 }
}

let restoring = false
let lastChange = -Infinity

/** Put back a state from the history. The change this makes is not itself a step. */
function restore(state: Partial<State>) {
  restoring = true
  useStore.setState(state)
  restoring = false
  lastChange = -Infinity // whatever is done next is a new step
}

// Record the model as it was before each change, so the change can be undone.
useStore.subscribe((s, previous) => {
  if (restoring || s.historyEpoch !== previous.historyEpoch || MODEL_KEYS.every((k) => s[k] === previous[k])) return
  const now = Date.now()
  const sameStep = now - lastChange < UNDO_PAUSE
  lastChange = now
  if (sameStep && s.future.length === 0) return
  useStore.setState({ past: sameStep ? s.past : [...s.past, snapshot(previous)].slice(-UNDO_LIMIT), future: [] })
})
