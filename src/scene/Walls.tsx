import { useMemo, useRef } from 'react'
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Plane, Vector3 } from 'three'
import { useThree, type ThreeEvent } from '@react-three/fiber'
import { Edges } from '@react-three/drei'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { useStore } from '../store'
import { wallFootprints, type Footprint } from '../model/wallGeometry'
import { wallMeshData } from '../model/wallMesh'
import { CUT_HEIGHT, cutOpenings, cutWall } from '../model/cutaway'
import type { Opening } from '../model/openings'
import { endsAt, snapEnd, type Vec2, type Wall, type WallEnd } from '../model/walls'
import { ScreenDot } from './ScreenDot'
import { Surface } from './Surface'

const MAX_CLICK_DRAG_PX = 4
const GROUND = new Plane(new Vector3(0, 1, 0), 0)
/** A press this close to a selected wall's end moves that end. */
const END_REACH = 0.35
/** A dragged end snaps onto another wall within this many metres. */
const SNAP = 0.2

/** Extruded walls. Geometry and materials are rebuilt from the wall data whenever it changes. */
export function Walls() {
  const walls = useStore((s) => s.walls)
  const selectedWallId = useStore((s) => s.selectedWallId)
  const tool = useStore((s) => s.tool)
  const selectWall = useStore((s) => s.selectWall)
  const alsoSelected = useStore((s) => s.alsoSelected)
  const toggleSelected = useStore((s) => s.toggleSelected)
  const placeOpening = useStore((s) => s.placeOpening)
  // Walking shows the walls at full height.
  const cut = useStore((s) => (s.cutaway && s.tool !== 'walk' ? CUT_HEIGHT : null))
  const openings = useStore((s) => s.openings)
  const footprints = useMemo(() => wallFootprints(walls), [walls])
  const openingsByWall = useMemo(() => {
    const map = new Map<string, Opening[]>()
    for (const o of openings) map.set(o.wallId, [...(map.get(o.wallId) ?? []), o])
    return map
  }, [openings])

  return (
    <group>
      {walls.map((w) => (
        <WallMesh
          key={w.id}
          wall={w}
          footprint={footprints.get(w.id)!}
          openings={openingsByWall.get(w.id) ?? NO_OPENINGS}
          cut={cut}
          selected={w.id === selectedWallId || alsoSelected.includes(w.id)}
          draggable={tool === 'none'}
          onPick={
            tool === 'none'
              ? (_, shift) => (shift ? toggleSelected(w.id) : selectWall(w.id))
              : tool === 'door' || tool === 'window'
                ? (point) => placeOpening(w.id, distanceAlong(w, point))
                : undefined
          }
        />
      ))}
    </group>
  )
}

const NO_OPENINGS: Opening[] = []

interface WallMeshProps {
  wall: Wall
  footprint: Footprint
  openings: Opening[]
  /** In cutaway view, the height to draw the wall cut off at. */
  cut: number | null
  selected: boolean
  /** Called with the clicked point, in world metres. */
  onPick?: (point: Vec2, shift: boolean) => void
  /** The wall can be slid, and its ends moved, while nothing else is being placed. */
  draggable: boolean
}

/** How far along the wall's centreline a point is, from the wall's start. */
function distanceAlong(wall: Wall, point: Vec2): number {
  const dx = wall.end.x - wall.start.x
  const dz = wall.end.z - wall.start.z
  return ((point.x - wall.start.x) * dx + (point.z - wall.start.z) * dz) / Math.hypot(dx, dz)
}

function WallMesh({ wall, footprint, openings, cut, selected, onPick, draggable }: WallMeshProps) {
  const geometry = useMemo(() => {
    const { positions, uvs } = cut
      ? wallMeshData(cutWall(wall, cut), footprint, cutOpenings(openings, cut))
      : wallMeshData(wall, footprint, openings)
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(positions, 3))
    g.setAttribute('uv', new Float32BufferAttribute(uvs, 2))
    g.computeVertexNormals()
    return g
  }, [wall, footprint, openings, cut])
  const controls = useThree((s) => s.controls) as OrbitControlsImpl | null
  const slideWall = useStore((s) => s.slideWall)
  const moveWallEnds = useStore((s) => s.moveWallEnds)
  /** The drag in progress: sliding the wall, or moving one end with the ends of the walls that meet it. */
  const drag = useRef<{ kind: 'slide'; x: number; z: number } | { kind: 'end'; ends: WallEnd[] } | null>(null)
  const ground = (e: ThreeEvent<PointerEvent>) => e.ray.intersectPlane(GROUND, new Vector3())
  // A little above the wall's top, so seen from above the grip is nearer than the wall.
  const gripHeight = (cut === null ? wall.height : Math.min(cut, wall.height)) + 0.05

  const onClick = onPick
    ? (e: ThreeEvent<MouseEvent>) => {
        if (e.delta > MAX_CLICK_DRAG_PX) return
        e.stopPropagation()
        onPick({ x: e.point.x, z: e.point.z }, e.nativeEvent.shiftKey)
      }
    : undefined

  /** Start sliding the wall (which null) or moving one of its ends with the walls that meet it there. */
  const startDrag = (e: ThreeEvent<PointerEvent>, which: 'start' | 'end' | null) => {
    // Only a selected wall drags: a drag that starts on any other wall still turns the camera.
    if (!draggable || !selected || e.button !== 0 || e.nativeEvent.shiftKey) return
    const hit = ground(e)
    if (!hit) return
    e.stopPropagation()
    drag.current = which
      ? { kind: 'end', ends: endsAt(useStore.getState().walls, wall[which]) }
      : { kind: 'slide', x: hit.x, z: hit.z }
    ;(e.target as Element).setPointerCapture(e.pointerId)
    if (controls) controls.enabled = false
  }
  const onPointerMove = (e: ThreeEvent<PointerEvent>) => {
    const hit = drag.current && ground(e)
    if (!hit || !drag.current) return
    const at = { x: hit.x, z: hit.z }
    if (drag.current.kind === 'end') {
      const { ends } = drag.current
      moveWallEnds(ends, snapEnd(at, useStore.getState().walls, ends.map((x) => x.id), SNAP))
      return
    }
    // Slide across the wall, so a drag along it does not change its length.
    const dx = wall.end.x - wall.start.x
    const dz = wall.end.z - wall.start.z
    const len = Math.hypot(dx, dz) || 1
    const nx = -dz / len
    const nz = dx / len
    const move = (at.x - drag.current.x) * nx + (at.z - drag.current.z) * nz
    if (Math.abs(move) < 1e-4) return
    slideWall(wall.id, nx * move, nz * move)
    drag.current = { kind: 'slide', x: at.x, z: at.z }
  }
  const endDrag = (e: ThreeEvent<PointerEvent>) => {
    if (!drag.current) return
    drag.current = null
    ;(e.target as Element).releasePointerCapture(e.pointerId)
    if (controls) controls.enabled = true
  }

  return (
    <group>
      <mesh
        geometry={geometry}
        castShadow
        receiveShadow
        onClick={onClick}
        onPointerDown={draggable ? (e) => startDrag(e, null) : undefined}
        onPointerMove={draggable ? onPointerMove : undefined}
        onPointerUp={draggable ? endDrag : undefined}
        onLostPointerCapture={draggable ? endDrag : undefined}
      >
        {/* Both faces cast shadows: with the far face alone, sunlight leaks in along the room's corners. */}
        <Surface material={wall.material} shadowSide={DoubleSide} />
        {/* The selection outline leaves the surface colour untouched, so materials can be judged. */}
        {selected && <Edges color="#36c5f0" lineWidth={3} threshold={15} />}
      </mesh>
      {selected && draggable && (
        <>
          <ScreenDot p={wall.start} color="#36c5f0" radiusPx={6} />
          <ScreenDot p={wall.end} color="#36c5f0" radiusPx={6} />
          {/* Unseen grips round each end, the wall's full height, so a press at a corner reaches this wall and not the one meeting it. */}
          {(['start', 'end'] as const).map((which) => (
            <mesh
              key={which}
              position={[wall[which].x, gripHeight / 2, wall[which].z]}
              onPointerDown={(e) => startDrag(e, which)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onLostPointerCapture={endDrag}
            >
              <cylinderGeometry args={[END_REACH, END_REACH, gripHeight, 16]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            </mesh>
          ))}
        </>
      )}
    </group>
  )
}
