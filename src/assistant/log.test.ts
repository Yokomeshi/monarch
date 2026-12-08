import { describe, expect, it } from 'vitest'
import type { Message } from '../chat/agentLoop'
import { logOf } from './Assistant'

describe('logOf', () => {
  it('writes the calls and results as text, without pictures, and passes over blocks it does not know', () => {
    const messages = [
      { role: 'user', content: 'build this' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'a', name: 'look', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'Not ready.' }, { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } }] }] },
    ] as unknown as Message[]
    expect(logOf(messages)).toBe('--- user\nbuild this\n--- assistant\nReading.\nCALL look {}\n--- user\nRESULT (error) Not ready.\nRESULT (picture)')
  })
})
