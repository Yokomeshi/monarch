// The page that runs inside the viewport's iframe. The agent's code is untrusted, so the iframe is
// sandboxed without allow-same-origin: it cannot reach the app, its storage or the password. It talks
// to the app only through postMessage.
//
// App -> page: { type: 'render', id, code } | { type: 'screenshot', id } | { type: 'loadModel', id, name, glb } | { type: 'measure', id } | { type: 'camera', id, mode, position?, lookAt?, fov? } | { type: 'material', id, target, look }
// Page -> app: { type: 'ready' } | { type: 'done', id, error?, size?, objects?, inside?, changed?, targets? } | { type: 'shot', id, dataUrl }

// three's package exports hide these files, so they are read by path. The ES module is used
// because three.cjs is only a deprecated stub that requires it.
import threeModule from '../../node_modules/three/build/three.module.js?raw'
import threeCore from '../../node_modules/three/build/three.core.js?raw'
import gltfLoader from '../../node_modules/three/examples/jsm/loaders/GLTFLoader.js?raw'
import geometryUtils from '../../node_modules/three/examples/jsm/utils/BufferGeometryUtils.js?raw'
import skeletonUtils from '../../node_modules/three/examples/jsm/utils/SkeletonUtils.js?raw'
import { skyFor } from './atmosphere'

/** The script that sets up the renderer, orbit controls and the message handling, as plain JavaScript. */
const HARNESS = `
// The sun, sky and weather maths, copied in as source text (see atmosphere.ts).
const skyFor = ${skyFor.toString()}

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = THREE.PCFSoftShadowMap
document.body.appendChild(renderer.domElement)
const scene = new THREE.Scene()
scene.background = new THREE.Color(0xe9eaec)
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500)

const hemi = new THREE.HemisphereLight(0xffffff, 0x9a9a9a, 1.1)
const sun = new THREE.DirectionalLight(0xffffff, 1.4)
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.bias = -0.0005
const grid = new THREE.GridHelper(40, 40, 0x8a8f98, 0xc4c7cc)
grid.material.transparent = true
const base = [hemi, sun, sun.target, grid]

// Orbit around a target: drag to turn, wheel to zoom, shift-drag to slide.
const target = new THREE.Vector3(0, 1, 0)
let yaw = 0.7, pitch = 0.5, distance = 9
function placeCamera() {
  camera.position.set(
    target.x + distance * Math.cos(pitch) * Math.sin(yaw),
    target.y + distance * Math.sin(pitch),
    target.z + distance * Math.cos(pitch) * Math.cos(yaw),
  )
  camera.lookAt(target)
}

// A camera the model has placed: it stands at a point and looks around from there. null means the orbit view above.
let eye = null
function placeEye() {
  const d = new THREE.Vector3(Math.sin(eye.yaw) * Math.cos(eye.pitch), Math.sin(eye.pitch), Math.cos(eye.yaw) * Math.cos(eye.pitch))
  camera.position.copy(eye.position)
  camera.lookAt(eye.position.clone().add(d))
}
function setOverview() {
  eye = null
  camera.fov = 50
  camera.updateProjectionMatrix()
}
function setEye(position, lookAt, fov) {
  const from = new THREE.Vector3(...position), d = new THREE.Vector3(...lookAt).sub(from)
  eye = { position: from, yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) }
  camera.fov = fov
  camera.updateProjectionMatrix()
}
/** Whether the point is within the room's or walls' floor area. null when the scene has neither. */
function insideRoom(p) {
  const box = new THREE.Box3()
  for (const o of scene.children) if (o.name === 'room' || o.name === 'walls') box.expandByObject(o)
  if (box.isEmpty()) return null
  return p.x > box.min.x && p.x < box.max.x && p.z > box.min.z && p.z < box.max.z && p.y > 0
}

let drag = null
addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 2 } })
addEventListener('pointerup', () => { drag = null })
addEventListener('contextmenu', (e) => e.preventDefault())
addEventListener('pointermove', (e) => {
  if (!drag) return
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y
  drag.x = e.clientX; drag.y = e.clientY
  if (eye) {
    // Look around from where the camera stands: the view follows the drag, as in a street view.
    eye.yaw += dx * 0.004
    eye.pitch = Math.max(-1.5, Math.min(1.5, eye.pitch + dy * 0.004))
  } else if (drag.pan) {
    const k = distance * 0.002
    target.x -= (Math.cos(yaw) * dx) * k; target.z += (Math.sin(yaw) * dx) * k
    target.y += dy * k
  } else {
    yaw -= dx * 0.006
    pitch = Math.max(-0.05, Math.min(1.5, pitch + dy * 0.006))
  }
})
addEventListener('wheel', (e) => {
  if (eye) {
    camera.fov = Math.max(20, Math.min(110, camera.fov * Math.exp(e.deltaY * 0.001)))
    camera.updateProjectionMatrix()
  } else {
    distance = Math.max(0.5, Math.min(80, distance * Math.exp(e.deltaY * 0.001)))
  }
}, { passive: true })
addEventListener('dblclick', setOverview) // back to the view of the whole scene

function resize() {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / Math.max(innerHeight, 1)
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()

function draw() { if (eye) placeEye(); else placeCamera(); renderer.render(scene, camera) }
;(function loop() { draw(); requestAnimationFrame(loop) })()

function clear() {
  for (const child of [...scene.children]) {
    if (base.includes(child)) continue
    scene.remove(child)
    child.traverse((o) => {
      o.geometry?.dispose()
      for (const m of [].concat(o.material ?? [])) m.dispose()
    })
  }
}

// 3D models made from photos, by name. They survive each render, so the code can clone them into a new scene.
const models = {}
function loadModel(name, glb) {
  return new Promise((resolve, reject) => {
    new GLTFLoader().parse(glb, '', (gltf) => {
      // Stand it on the floor at the origin, so placing it is only a matter of moving the wrapper.
      const box = new THREE.Box3().setFromObject(gltf.scene)
      const size = box.getSize(new THREE.Vector3()), middle = box.getCenter(new THREE.Vector3())
      gltf.scene.position.set(-middle.x, -box.min.y, -middle.z)
      const wrapper = new THREE.Group()
      wrapper.add(gltf.scene)
      models[name] = wrapper
      resolve([size.x, size.y, size.z])
    }, reject)
  })
}

// Helpers for the agent's code. Axes: x is width, y is up, z is depth, and the floor is y = 0.

/** A room centred on the origin: a floor and four walls that face inward, so from outside the walls cannot be seen (a dollhouse view). */
function room(width, depth, height) {
  const group = new THREE.Group()
  group.name = 'room'
  const wall = new THREE.MeshStandardMaterial({ color: 0xf2efe9 })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshStandardMaterial({ color: 0xd9c8a9 }))
  floor.rotation.x = -Math.PI / 2
  floor.userData.part = 'floor'
  group.add(floor)
  // Faces down, so from above (the overview) it cannot be seen, and from inside it is the ceiling.
  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshStandardMaterial({ color: 0xf7f5f0 }))
  ceiling.rotation.x = Math.PI / 2
  ceiling.position.y = height
  ceiling.userData.part = 'ceiling'
  group.add(ceiling)
  for (const [w, x, z, turn] of [[width, 0, -depth / 2, 0], [width, 0, depth / 2, Math.PI], [depth, -width / 2, 0, Math.PI / 2], [depth, width / 2, 0, -Math.PI / 2]]) {
    const side = new THREE.Mesh(new THREE.PlaneGeometry(w, height), wall)
    side.position.set(x, height / 2, z)
    side.rotation.y = turn
    side.userData.part = 'wall'
    group.add(side)
  }
  scene.add(group)
  return group
}

/**
 * Walls from a list, as read_floor_plan returns them: [{ start: [x, z], end: [x, z], thickness, openings: [{ position, width, kind }] }].
 * Each wall runs along its centre line. An opening is a gap along it, from \`position - width / 2\` to \`position + width / 2\`;
 * kind is 'door' (from the floor, 2.1 m high, with a closed door leaf in it), 'window' (from 0.9 m, 1.2 m high, with glass and a frame)
 * or 'opening' (like a door, but a plain gap with nothing in it); sill and height can override. Without a kind it is a door.
 * A floor goes under all of it, and a ceiling over it when the walls are 2.2 m or higher.
 * Options: { height } in metres, 2.5 by default. A lower height, such as 1.2, cuts the walls so the inside shows from outside.
 */
function walls(list, options) {
  const height = options && options.height > 0 ? options.height : 2.5
  const group = new THREE.Group()
  group.name = 'walls'
  const material = new THREE.MeshStandardMaterial({ color: 0xf2efe9 })
  const doorMaterial = new THREE.MeshStandardMaterial({ color: 0xc9b79a, roughness: 0.7 })
  // Glass does not hide what is behind it, and does not write depth, so it cannot hide the frame or the room beyond.
  const glassMaterial = new THREE.MeshStandardMaterial({ color: 0xcfe6f2, transparent: true, opacity: 0.25, roughness: 0.05, depthWrite: false })
  const xs = [], zs = []
  let widest = 0
  for (const wall of list) {
    const [x0, z0] = wall.start, [x1, z1] = wall.end
    const length = Math.hypot(x1 - x0, z1 - z0)
    const thickness = wall.thickness > 0 ? wall.thickness : 0.15
    xs.push(x0, x1); zs.push(z0, z1)
    widest = Math.max(widest, thickness)
    if (length === 0) continue
    const angle = Math.atan2(z1 - z0, x1 - x0)
    const cuts = (wall.openings || []).map((o) => {
      const kind = o.kind === 'window' || o.kind === 'opening' ? o.kind : 'door'
      const window = kind === 'window'
      const sill = Math.min(o.sill !== undefined ? o.sill : window ? 0.9 : 0, height)
      const top = Math.min(sill + (o.height !== undefined ? o.height : window ? 1.2 : 2.1), height)
      return { kind, from: Math.max(0, o.position - o.width / 2), to: Math.min(length, o.position + o.width / 2), sill, top }
    }).sort((a, b) => a.from - b.from)
    // The pieces of wall around the openings: [from, to, bottom, top] along the wall and up.
    const pieces = []
    let at = 0
    for (const c of cuts) {
      if (c.from > at) pieces.push([at, c.from, 0, height])
      if (c.sill > 0) pieces.push([c.from, c.to, 0, c.sill])
      if (c.top < height) pieces.push([c.from, c.to, c.top, height])
      at = Math.max(at, c.to)
    }
    if (at < length) pieces.push([at, length, 0, height])
    // What fills each opening: a door leaf, or glass in a frame. A plain opening has nothing.
    for (const c of cuts) {
      const [gap, high] = [c.to - c.from, c.top - c.sill]
      if (c.kind === 'opening' || gap < 0.1 || high < 0.1) continue
      const middle = (c.from + c.to) / 2
      const place = (mesh, along, up) => {
        mesh.position.set(x0 + Math.cos(angle) * along, up, z0 + Math.sin(angle) * along)
        mesh.rotation.y = -angle
        group.add(mesh)
        return mesh
      }
      if (c.kind === 'door') {
        place(new THREE.Mesh(new THREE.BoxGeometry(gap - 0.02, high - 0.01, 0.04), doorMaterial), middle, c.sill + (high - 0.01) / 2).userData.part = 'door'
      } else {
        place(new THREE.Mesh(new THREE.BoxGeometry(gap, high, 0.012), glassMaterial), middle, (c.sill + c.top) / 2).userData.part = 'window'
        // The frame: two bars up the sides and two across, each 5 cm, as thick as half the wall.
        const bar = 0.05, depth = Math.max(thickness * 0.5, 0.04)
        for (const side of [-1, 1]) place(new THREE.Mesh(new THREE.BoxGeometry(bar, high, depth), material), middle + side * (gap / 2 - bar / 2), (c.sill + c.top) / 2).userData.part = 'wall'
        for (const edge of [c.sill + bar / 2, c.top - bar / 2]) place(new THREE.Mesh(new THREE.BoxGeometry(gap - 2 * bar, bar, depth), material), middle, edge).userData.part = 'wall'
      }
    }
    for (let [a, b, bottom, top] of pieces) {
      // The ends of a wall reach half a thickness past its centre line, so corners are filled.
      if (a === 0) a = -thickness / 2
      if (b === length) b = length + thickness / 2
      if (b - a < 0.001 || top - bottom < 0.001) continue
      const box = new THREE.Mesh(new THREE.BoxGeometry(b - a, top - bottom, thickness), material)
      const middle = (a + b) / 2
      box.position.set(x0 + Math.cos(angle) * middle, (bottom + top) / 2, z0 + Math.sin(angle) * middle)
      box.rotation.y = -angle
      box.userData.part = 'wall'
      group.add(box)
    }
  }
  if (xs.length) {
    const [left, right, front, back] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(right - left + widest, back - front + widest), new THREE.MeshStandardMaterial({ color: 0xd9c8a9 }))
    floor.rotation.x = -Math.PI / 2
    floor.position.set((left + right) / 2, 0, (front + back) / 2)
    floor.userData.part = 'floor'
    group.add(floor)
    // A ceiling, facing down so it cannot be seen from above, unless the walls are cut low.
    if (height >= 2.2) {
      const ceiling = new THREE.Mesh(floor.geometry.clone(), new THREE.MeshStandardMaterial({ color: 0xf7f5f0 }))
      ceiling.rotation.x = Math.PI / 2
      ceiling.position.set(floor.position.x, height, floor.position.z)
      ceiling.userData.part = 'ceiling'
      group.add(ceiling)
    }
  }
  scene.add(group)
  return group
}

/**
 * Scales an object to exact sizes in metres: { x: width, y: height, z: depth }. A size left out follows the
 * average scale of the ones given, so the object is not squashed. Returns the size it now has.
 */
function fit(object, sizes) {
  const size = new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3())
  const wanted = { x: sizes.x, y: sizes.y, z: sizes.z }
  const factors = ['x', 'y', 'z'].filter((a) => wanted[a] > 0).map((a) => wanted[a] / size[a])
  if (factors.length === 0) return size
  const mean = factors.reduce((a, b) => a + b, 0) / factors.length
  const k = (a) => (wanted[a] > 0 ? wanted[a] / size[a] : mean)
  object.scale.multiply(new THREE.Vector3(k('x'), k('y'), k('z')))
  return new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3())
}

// How things look, as set by set_material, by target. They are applied again after every render, so a rebuilt scene keeps them.
const appearance = {}
const PARTS = { floor: 'floor', ceiling: 'ceiling', walls: 'wall', doors: 'door', windows: 'window' }

/** The meshes a target means: a surface of room() or walls(), or everything inside the object with that name. */
function meshesFor(target) {
  const found = []
  if (PARTS[target]) {
    scene.traverse((o) => { if (o.isMesh && o.userData.part === PARTS[target]) found.push(o) })
  } else {
    scene.traverse((o) => { if (o.name === target) o.traverse((m) => { if (m.isMesh && !found.includes(m)) found.push(m) }) })
  }
  return found
}

/** What set_material can be pointed at now. */
function lookTargets() {
  const names = new Set()
  scene.traverse((o) => { if (o.isMesh && o.userData.part) names.add(Object.keys(PARTS).find((k) => PARTS[k] === o.userData.part)) })
  for (const o of scene.children) if (!base.includes(o) && o.name) names.add(o.name)
  return [...names]
}

/** A tile of floor one metre square, drawn in \`color\`, as planks or as tiles. The same every time. */
function floorTexture(kind, color, width, depth) {
  let seed = 12345
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const g = canvas.getContext('2d')
  const base = new THREE.Color(color)
  const shade = (k) => '#' + base.clone().multiplyScalar(k).getHexString()
  g.fillStyle = shade(0.6) // the gaps between planks and the grout between tiles
  g.fillRect(0, 0, 512, 512)
  if (kind === 'planks') {
    const rows = 6, h = 512 / rows
    for (let r = 0; r < rows; r++) {
      const shift = (r * 173) % 512 // joints do not line up from row to row
      for (const x of [shift - 512, shift]) {
        g.fillStyle = shade(0.88 + random() * 0.24)
        g.fillRect(x + 1.5, r * h + 1.5, 509, h - 3)
        g.strokeStyle = 'rgba(0, 0, 0, 0.07)'
        g.lineWidth = 1
        for (let i = 0; i < 5; i++) {
          const y = r * h + 4 + random() * (h - 8)
          g.beginPath(); g.moveTo(x + 2, y); g.lineTo(x + 510, y + (random() - 0.5) * 6); g.stroke()
        }
      }
    }
  } else {
    const n = 4, size = 512 / n
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.fillStyle = shade(0.94 + random() * 0.12); g.fillRect(i * size + 3, j * size + 3, size - 6, size - 6) }
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  texture.repeat.set(width, depth)
  return texture
}

/** Applies a look ({ color, roughness, metalness, texture }) to what the target means. Returns how many meshes it changed. */
function applyLook(target, look) {
  const meshes = meshesFor(target)
  for (const mesh of meshes) {
    for (const material of [].concat(mesh.material)) {
      if (material.userData.original === undefined) material.userData.original = material.color.getHex()
      if (target === 'floor' && (look.texture === 'planks' || look.texture === 'tiles')) {
        const { width, height } = mesh.geometry.parameters
        if (material.map) material.map.dispose()
        material.map = floorTexture(look.texture, look.color || (look.texture === 'planks' ? '#b98c5a' : '#d6d2c8'), width, height)
        material.color.set(0xffffff) // the texture carries the colour
      } else {
        if (material.map) { material.map.dispose(); material.map = null }
        material.color.set(look.color !== undefined ? look.color : material.userData.original)
      }
      if (look.roughness !== undefined) material.roughness = look.roughness
      if (look.metalness !== undefined) material.metalness = look.metalness
      material.needsUpdate = true
    }
  }
  return meshes.length
}

/** Every named object in the scene, with its size and where it is, in metres. */
function measure() {
  return scene.children.filter((o) => !base.includes(o) && o.name).map((o) => {
    const box = new THREE.Box3().setFromObject(o)
    const size = box.getSize(new THREE.Vector3())
    return { name: o.name, size: [size.x, size.y, size.z], min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] }
  })
}

// The light the scene starts with, until the code calls atmosphere().
let sky = null
function defaults() {
  sky = null
  scene.background = new THREE.Color(0xe9eaec)
  scene.fog = null
  hemi.intensity = 1.1
  grid.material.opacity = 1
  sun.color.set(0xffffff)
  sun.intensity = 1.4
  sun.position.set(5, 10, 6)
  sun.target.position.set(0, 0, 0)
  sun.castShadow = false
}

/** Sets the time of day and weather: the sun, the sky, fog and shadows. Options: { hour: 0 to 24, weather: 'clear' | 'overcast' | 'fog' }. */
function atmosphere(options) {
  const o = options || {}
  const hour = Number(o.hour === undefined ? 12 : o.hour)
  if (!Number.isFinite(hour)) throw new Error('atmosphere: hour must be a number from 0 to 24')
  const weather = o.weather === undefined ? 'clear' : o.weather
  if (!['clear', 'overcast', 'fog'].includes(weather)) throw new Error("atmosphere: weather must be 'clear', 'overcast' or 'fog'")
  sky = skyFor(hour, weather)
  scene.background = new THREE.Color(sky.background)
  scene.fog = sky.fog ? new THREE.Fog(sky.background, 6, 30) : null
  hemi.intensity = sky.skyLight
  grid.material.opacity = Math.min(1, Math.max(0.2, sky.skyLight)) // dim with the light, so it does not glow at night
  sun.color.set(sky.lightColor)
  sun.intensity = sky.lightIntensity
}

/** Aims the light at the scene and lets what it holds cast and catch shadows. The room's own floor and walls only catch them. */
function lightScene(center, radius) {
  const d = sky.lightDirection
  sun.position.set(center.x + d[0] * radius * 3, center.y + d[1] * radius * 3, center.z + d[2] * radius * 3)
  sun.target.position.copy(center)
  sun.castShadow = sky.shadows
  const lens = sun.shadow.camera
  lens.left = -radius * 1.5; lens.right = radius * 1.5; lens.top = radius * 1.5; lens.bottom = -radius * 1.5
  lens.near = 0.5; lens.far = radius * 6 + 10
  lens.updateProjectionMatrix()
  scene.traverse((o) => {
    if (!o.isMesh) return
    o.castShadow = !(o.parent && (o.parent.name === 'room' || o.parent.name === 'walls'))
    o.receiveShadow = true
  })
}

/** Points the camera at what the scene holds, from far enough to see all of it. */
function frame() {
  const box = new THREE.Box3()
  for (const o of scene.children) if (!base.includes(o)) box.expandByObject(o)
  if (box.isEmpty()) return
  box.getCenter(target)
  const radius = box.getSize(new THREE.Vector3()).length() / 2
  if (radius > 0) distance = Math.max(2, Math.min(80, (radius / Math.sin((camera.fov * Math.PI) / 360)) * 1.1))
  if (sky && radius > 0) lightScene(box.getCenter(new THREE.Vector3()), radius)
}

function render(code) {
  clear()
  for (const o of base) if (!scene.children.includes(o)) scene.add(o)
  target.set(0, 1, 0); yaw = 0.7; pitch = 0.5; distance = 9
  defaults()
  new Function('THREE', 'scene', 'camera', 'renderer', 'models', 'room', 'fit', 'atmosphere', 'walls', code)(THREE, scene, camera, renderer, models, room, fit, atmosphere, walls)
  for (const [target, look] of Object.entries(appearance)) applyLook(target, look) // the looks set so far survive a rebuilt scene
  frame()
}

function screenshot(side) {
  draw()
  const scale = Math.min(1, side / Math.max(renderer.domElement.width, renderer.domElement.height))
  const copy = document.createElement('canvas')
  copy.width = Math.round(renderer.domElement.width * scale)
  copy.height = Math.round(renderer.domElement.height * scale)
  copy.getContext('2d').drawImage(renderer.domElement, 0, 0, copy.width, copy.height)
  return copy.toDataURL('image/jpeg', 0.85)
}

addEventListener('message', (e) => {
  const { type, id, code, name } = e.data ?? {}
  if (type === 'render') {
    try { render(String(code)); parent.postMessage({ type: 'done', id }, '*') }
    catch (err) { parent.postMessage({ type: 'done', id, error: String(err && err.stack ? err.stack : err).slice(0, 1500) }, '*') }
  } else if (type === 'loadModel') {
    loadModel(String(name), e.data.glb).then(
      (size) => parent.postMessage({ type: 'done', id, size }, '*'),
      (err) => parent.postMessage({ type: 'done', id, error: String((err && err.message) || err).slice(0, 500) }, '*'),
    )
  } else if (type === 'material') {
    const target = String(e.data.target)
    if (meshesFor(target).length === 0) {
      parent.postMessage({ type: 'done', id, changed: 0, targets: lookTargets() }, '*')
    } else {
      appearance[target] = Object.assign(appearance[target] || {}, e.data.look)
      parent.postMessage({ type: 'done', id, changed: applyLook(target, appearance[target]), targets: lookTargets() }, '*')
    }
  } else if (type === 'camera') {
    if (e.data.mode === 'overview') setOverview()
    else setEye(e.data.position, e.data.lookAt, e.data.fov)
    parent.postMessage({ type: 'done', id, inside: e.data.mode === 'overview' ? null : insideRoom(eye.position) }, '*')
  } else if (type === 'measure') {
    parent.postMessage({ type: 'done', id, objects: measure() }, '*')
  } else if (type === 'screenshot') {
    parent.postMessage({ type: 'shot', id, dataUrl: screenshot(Number(e.data.side) || 768) }, '*')
  }
})
parent.postMessage({ type: 'ready' }, '*')
`

/** Text for inside a <script> as a string literal: a script cannot contain its own closing tag or an HTML comment opener. */
const literal = (text: string) => JSON.stringify(text).replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--')

/**
 * Loads three.js from its own source text, then runs the harness. The sandboxed page has no origin
 * to fetch files from, but blob: URLs it makes itself can be imported, so it needs no network.
 */
const BOOT = `
const patch = (source, imports) => {
  for (const [from, to] of Object.entries(imports)) source = source.split("'" + from + "'").join(JSON.stringify(to))
  return source
}
const blob = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))
const three = blob(patch(MODULE, { './three.core.js': blob(CORE) }))
const utils = blob(patch(GEOMETRY_UTILS, { three }))
const skeleton = blob(patch(SKELETON_UTILS, { three }))
const loader = blob(patch(GLTF, { three, '../utils/BufferGeometryUtils.js': utils, '../utils/SkeletonUtils.js': skeleton }))
Promise.all([import(three), import(loader)]).then(([module, gltf]) => {
  window.THREE = module
  window.GLTFLoader = gltf.GLTFLoader
  const script = document.createElement('script')
  script.textContent = HARNESS
  document.body.appendChild(script)
})
`

/** The document for the iframe's srcdoc. three.js is inlined, so the viewport works offline. */
export const viewportDocument = (): string =>
  `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden}canvas{display:block}</style>` +
  `<script>const CORE=${literal(threeCore)},MODULE=${literal(threeModule)},GLTF=${literal(gltfLoader)},GEOMETRY_UTILS=${literal(geometryUtils)},SKELETON_UTILS=${literal(skeletonUtils)},HARNESS=${literal(HARNESS)};${BOOT}</script>`
