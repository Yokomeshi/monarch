import { describe, expect, it } from 'vitest'
import { describeCamera, parseCamera, type CameraRequest } from './camera'

describe('parseCamera', () => {
  it('reads a position, a point to look at, and a field of view, with 65 degrees by default', () => {
    expect(parseCamera({ position: [0, 1.6, 2], look_at: [0, 1, -2.5], fov: 75 })).toEqual({ mode: 'eye', position: [0, 1.6, 2], lookAt: [0, 1, -2.5], fov: 75 })
    expect(parseCamera({ position: [0, 1.6, 2], look_at: [0, 1, -2.5] })).toMatchObject({ fov: 65 })
  })

  it('goes back to the overview', () => {
    expect(parseCamera({ mode: 'overview' })).toEqual({ mode: 'overview' })
  })

  it('says what is wrong rather than guessing', () => {
    const bad = (input: Record<string, unknown>) => parseCamera(input) as string
    expect(bad({ look_at: [0, 1, 0] })).toContain('position must be three numbers')
    expect(bad({ position: [0, 1.6], look_at: [0, 1, 0] })).toContain('position must be three numbers')
    expect(bad({ position: [0, '1.6', 2], look_at: [0, 1, 0] })).toContain('position must be three numbers')
    expect(bad({ position: [0, 1.6, 2] })).toContain('look_at must be three numbers')
    expect(bad({ position: [0, 160, 20000], look_at: [0, 1, 0] })).toContain('position must be three numbers') // centimetres by mistake
    expect(bad({ position: [1, 1.6, 2], look_at: [1, 1.6, 2] })).toContain('different point')
    expect(bad({ position: [0, 1.6, 2], look_at: [0, 1, 0], fov: 5 })).toContain('fov must be between 20 and 110')
    expect(bad({ position: [0, 1.6, 2], look_at: [0, 1, 0], fov: 'wide' })).toContain('fov must be between')
  })
})

describe('describeCamera', () => {
  const eye: CameraRequest = { mode: 'eye', position: [0, 1.6, 2], lookAt: [0, 1, -2.5], fov: 65 }

  it('says where the camera is, and whether that is in the room', () => {
    expect(describeCamera(eye, { inside: true })).toBe('The camera is at (0, 1.6, 2) looking at (0, 1, -2.5), field of view 65 degrees. It is inside the room.')
    expect(describeCamera(eye, { inside: null })).toBe('The camera is at (0, 1.6, 2) looking at (0, 1, -2.5), field of view 65 degrees.')
  })

  it('warns when the camera is outside the room', () => {
    expect(describeCamera(eye, { inside: false })).toContain('outside the room, so the walls will block the view')
  })

  it('confirms the overview', () => {
    expect(describeCamera({ mode: 'overview' }, { inside: null })).toContain('back to the overview')
  })
})
