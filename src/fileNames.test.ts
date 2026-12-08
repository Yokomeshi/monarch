import { describe, expect, it } from 'vitest'

// The paths of every source file, without loading any of them.
const paths = Object.keys(import.meta.glob(['./**/*.{ts,tsx}', '../worker/**/*.ts']))

describe('source file names', () => {
  it('finds the source files', () => {
    expect(paths.length).toBeGreaterThan(80)
    expect(paths).toContain('./assistant/Assistant.tsx')
    expect(paths).toContain('../worker/agent.ts')
  })

  // macOS and Windows treat Assistant.tsx and assistant.ts as the same name when a file is looked up
  // without its extension, so an import of './Assistant' can be given './assistant.ts'. Linux, where the
  // tests run, tells them apart: the app then works here and is a blank page on a Mac.
  it('never differ only by letter case or by .ts against .tsx, which a Mac cannot tell apart on import', () => {
    const seen = new Map<string, string>()
    const clashes: string[] = []
    for (const path of paths) {
      if (/\.test\.tsx?$/.test(path)) continue // imported by nothing
      const key = path.replace(/\.tsx?$/, '').toLowerCase()
      const other = seen.get(key)
      if (other) clashes.push(`${other} and ${path}`)
      seen.set(key, path)
    }
    expect(clashes).toEqual([])
  })
})
