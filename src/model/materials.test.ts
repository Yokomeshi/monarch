import { describe, expect, it } from 'vitest'
import { applyFloorPattern, applyPreset, DEFAULT_MATERIAL, matchingPreset, PRESETS, ROOM_DEFAULTS } from './materials'

describe('materials', () => {
  it('the default material is the first preset', () => {
    expect(matchingPreset(DEFAULT_MATERIAL)).toBe(PRESETS[0])
  })

  it('applying a preset sets its values, removes any texture or pattern and keeps the tile size', () => {
    const textured = { ...DEFAULT_MATERIAL, textureId: 'abc', pattern: 'planks' as const, tileSize: 2 }
    const brick = PRESETS.find((p) => p.name === 'Brick')!
    const m = applyPreset(textured, brick)
    expect(m).toEqual({ color: brick.color, roughness: brick.roughness, metalness: brick.metalness, textureId: null, pattern: null, tileSize: 2 })
    expect(matchingPreset(m)).toBe(brick)
  })

  it('a customised, textured or patterned material matches no preset', () => {
    expect(matchingPreset({ ...DEFAULT_MATERIAL, roughness: 0.5 })).toBeUndefined()
    expect(matchingPreset({ ...DEFAULT_MATERIAL, textureId: 'abc' })).toBeUndefined()
    expect(matchingPreset({ ...DEFAULT_MATERIAL, pattern: 'tiles' })).toBeUndefined()
  })

  it('new rooms default to wood-coloured planks on the floor', () => {
    expect(ROOM_DEFAULTS.floor.pattern).toBe('planks')
    expect(applyFloorPattern(DEFAULT_MATERIAL, 'tiles').pattern).toBe('tiles')
    expect(applyFloorPattern(DEFAULT_MATERIAL, 'tiles').textureId).toBeNull()
  })

  it('preset values are valid PBR parameters', () => {
    for (const p of PRESETS) {
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/)
      expect(p.roughness).toBeGreaterThanOrEqual(0)
      expect(p.roughness).toBeLessThanOrEqual(1)
      expect(p.metalness).toBeGreaterThanOrEqual(0)
      expect(p.metalness).toBeLessThanOrEqual(1)
    }
  })
})
