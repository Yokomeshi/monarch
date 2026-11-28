import { describe, expect, it } from 'vitest'
import { describeMaterial, parseMaterial, unknownTarget } from './material'

describe('parseMaterial', () => {
  it('reads a colour, shine and a floor texture', () => {
    expect(parseMaterial({ target: 'floor', color: '#B98C5A', roughness: 0.6, metalness: 0, texture: 'planks' })).toEqual({
      target: 'floor',
      color: '#b98c5a',
      roughness: 0.6,
      metalness: 0,
      texture: 'planks',
    })
    expect(parseMaterial({ target: 'sofa', color: '#6b7f99' })).toEqual({ target: 'sofa', color: '#6b7f99' })
  })

  it('says what is wrong rather than guessing', () => {
    const bad = (input: Record<string, unknown>) => parseMaterial(input) as string
    expect(bad({ color: '#ffffff' })).toContain('target must be')
    expect(bad({ target: '  ', color: '#ffffff' })).toContain('target must be')
    expect(bad({ target: 'floor', color: 'oak' })).toContain('hex colour')
    expect(bad({ target: 'floor', color: '#fff' })).toContain('hex colour')
    expect(bad({ target: 'floor', roughness: 2 })).toContain('roughness must be a number from 0 to 1')
    expect(bad({ target: 'floor', metalness: '0.5' })).toContain('metalness must be a number from 0 to 1')
    expect(bad({ target: 'floor', texture: 'marble' })).toContain('texture must be one of')
    expect(bad({ target: 'sofa', texture: 'planks' })).toContain('floor only')
    expect(bad({ target: 'floor' })).toContain('at least one')
  })

  it('has no way to change a size or a position', () => {
    const parsed = parseMaterial({ target: 'sofa', color: '#112233', scale: 3, position: [1, 2, 3] }) as unknown as Record<string, unknown>
    expect(Object.keys(parsed).sort()).toEqual(['color', 'target'])
  })
})

describe('messages', () => {
  it('lists what can be changed when the target is unknown', () => {
    expect(unknownTarget('couch', ['floor', 'walls', 'sofa'])).toBe('Nothing in the scene is called "couch". You can change: floor, walls, sofa.')
    expect(unknownTarget('couch', [])).toContain('the scene is empty')
  })

  it('says what changed, and that sizes did not', () => {
    const text = describeMaterial({ target: 'floor', color: '#b98c5a', texture: 'planks' }, { changed: 1, targets: [] })
    expect(text).toBe('Changed the floor (1 piece): color #b98c5a, texture planks. It stays this way when the scene is redrawn. Sizes and positions are unchanged.')
    expect(describeMaterial({ target: 'walls', roughness: 1 }, { changed: 12, targets: [] })).toContain('12 pieces')
  })
})
