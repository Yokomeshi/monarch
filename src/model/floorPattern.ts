// Procedural 1 m floor tiles: wood planks or ceramic tiles, drawn once and repeated by Surface.

import { CanvasTexture, SRGBColorSpace, RepeatWrapping, Color } from 'three'

export type FloorPattern = 'planks' | 'tiles'

const SIZE = 512

/** A seamless floor pattern as a three.js texture that repeats every `tileSize` metres. */
export function floorPatternTexture(kind: FloorPattern, color: string, tileSize: number): CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIZE
  const g = canvas.getContext('2d')!
  let seed = 12345
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
  const base = new Color(color)
  const shade = (k: number) => `#${base.clone().multiplyScalar(k).getHexString()}`
  g.fillStyle = shade(0.6) // gaps between planks / grout between tiles
  g.fillRect(0, 0, SIZE, SIZE)
  if (kind === 'planks') {
    const rows = 6
    const h = SIZE / rows
    for (let r = 0; r < rows; r++) {
      const shift = (r * 173) % SIZE
      for (const x of [shift - SIZE, shift]) {
        g.fillStyle = shade(0.88 + random() * 0.24)
        g.fillRect(x + 1.5, r * h + 1.5, SIZE - 3, h - 3)
        g.strokeStyle = 'rgba(0, 0, 0, 0.07)'
        g.lineWidth = 1
        for (let i = 0; i < 5; i++) {
          const y = r * h + 4 + random() * (h - 8)
          g.beginPath()
          g.moveTo(x + 2, y)
          g.lineTo(x + SIZE - 2, y + (random() - 0.5) * 6)
          g.stroke()
        }
      }
    }
  } else {
    const n = 4
    const cell = SIZE / n
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        g.fillStyle = shade(0.94 + random() * 0.12)
        g.fillRect(i * cell + 3, j * cell + 3, cell - 6, cell - 6)
      }
    }
  }
  const texture = new CanvasTexture(canvas)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 8
  texture.repeat.set(1 / tileSize, 1 / tileSize)
  texture.needsUpdate = true
  return texture
}
