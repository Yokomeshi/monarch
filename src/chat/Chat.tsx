import { useEffect, useMemo, useRef, useState } from 'react'
import { photoDataUrl } from '../ai/falClient'
import { AgentError, COMPARE_CAPTION, createToolContext, PLAN_CAPTION, RENDER_CAPTION, sendMessage, type Block, type Message } from './agentLoop'
import { createViewport } from './viewport'

/** Largest side of the copy kept for reading floor plans: the size the plan reader works at. */
const PLAN_SIDE = 1600

/** Same key as the main app, so one password entry covers both. */
const PASSWORD_KEY = 'monarch.accessPassword'
const readPassword = () => {
  try {
    return localStorage.getItem(PASSWORD_KEY) ?? ''
  } catch {
    return '' // no storage (private window, or blocked by the browser)
  }
}
const savePassword = (password: string) => {
  try {
    localStorage.setItem(PASSWORD_KEY, password)
  } catch {
    // Not remembered; asked for again next time.
  }
}

const RENDER_ALT = 'Photoreal render of the scene'
const PLAN_ALT = 'Floor plan with the walls and openings found'
const COMPARE_ALT = 'Photoreal render beside the 3D scene'

const TOOL_LABELS: Record<string, string> = { render_viewport: 'Drawing the viewport', screenshot_viewport: 'Checking the result', convert_length: 'Converting sizes', measure_scene: 'Measuring', set_camera: 'Moving the camera', set_material: 'Changing a material', compare_look: 'Comparing the scene with the render', render_photoreal: 'Making a photoreal picture (about 20 seconds)', read_floor_plan: 'Reading the floor plan', model_from_photo: 'Making a 3D model from your photo (1 to 2 minutes)' }

/** What the chat shows for a message: what was said, and a line for each tool the model used. */
type Line = { kind: 'user' | 'assistant' | 'tool'; text: string } | { kind: 'image'; src: string; alt: string }
function lines(message: Message): Line[] {
  if (typeof message.content === 'string') return [{ kind: message.role, text: message.content }]
  return message.content.flatMap((b: Block): Line[] => {
    if (b.type === 'text' && b.text.trim()) return [{ kind: message.role, text: b.text }]
    // A photoreal render or a floor plan reading is shown to the user. Plain screenshots are only for the model.
    if (b.type === 'tool_result' && Array.isArray(b.content) && b.content.some((c) => c.type === 'text' && (c.text === RENDER_CAPTION || c.text === PLAN_CAPTION || c.text === COMPARE_CAPTION))) {
      const alt = b.content.some((c) => c.type === 'text' && c.text === PLAN_CAPTION) ? PLAN_ALT : b.content.some((c) => c.type === 'text' && c.text === COMPARE_CAPTION) ? COMPARE_ALT : RENDER_ALT
      return b.content.flatMap((c): Line[] => (c.type === 'image' ? [{ kind: 'image', src: `data:${c.source.media_type};base64,${c.source.data}`, alt }] : []))
    }
    if (b.type === 'tool_use') return [{ kind: 'tool', text: TOOL_LABELS[b.name] ?? 'Working' }]
    return []
  })
}

/** A line of the chat, with the position among the photoreal renders if it is one. */
type Item = Line | { kind: 'image'; src: string; alt: string; render: number }

export function Chat() {
  const { iframe, viewport } = useMemo(createViewport, [])
  const stage = useRef<HTMLDivElement>(null)
  const ctx = useMemo(() => createToolContext(viewport), [viewport])
  // Photos waiting to go with the next message: the usual size, and a larger one for reading floor plans.
  const [attached, setAttached] = useState<{ photo: string; plan: string }[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // The viewport shows the live 3D scene, or one of the photoreal renders over it.
  const [tab, setTab] = useState<'3d' | 'photo'>('3d')
  const [viewing, setViewing] = useState(0)

  const items = useMemo(() => {
    let renders = 0
    return messages.flatMap(lines).map((l): Item => (l.kind === 'image' && l.alt === RENDER_ALT ? { ...l, render: renders++ } : l))
  }, [messages])
  const renders = useMemo(() => items.flatMap((l) => (l.kind === 'image' && 'render' in l ? [l] : [])), [items])

  // A new render is shown at once. The 3D scene stays loaded underneath, so it is not lost.
  const count = renders.length
  const seen = useRef(0)
  useEffect(() => {
    if (count > seen.current) {
      setViewing(count - 1)
      setTab('photo')
    }
    seen.current = count
  }, [count])

  useEffect(() => {
    const parent = stage.current
    parent?.appendChild(iframe)
    return () => void iframe.remove()
  }, [iframe])

  async function send() {
    const message = text.trim()
    if (!message || busy) return
    // Each photo is numbered, so the model can refer to it when it calls model_from_photo.
    const first = ctx.photos.length
    const content: Block[] = [
      ...attached.flatMap(({ photo }, i): Block[] => [
        { type: 'text', text: `Photo ${first + i + 1}:` },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: photo.split(',')[1] ?? '' } },
      ]),
      { type: 'text', text: message },
    ]
    setText('')
    setAttached([])
    setError('')
    setBusy(true)
    ctx.password = readPassword()
    ctx.photos.push(...attached.map((a) => a.photo))
    ctx.plans.push(...attached.map((a) => a.plan))
    for (let attempt = 0; ; attempt++) {
      try {
        const { messages: done, stoppedEarly } = await sendMessage(messages, attached.length ? content : message, ctx, setMessages)
        setMessages(done)
        if (stoppedEarly) setError('Stopped after too many steps. Send another message to continue.')
        break
      } catch (err) {
        if (err instanceof AgentError && err.status === 401 && attempt === 0) {
          const entered = window.prompt('Enter the access password')
          if (entered) {
            ctx.password = entered
            savePassword(entered)
            continue
          }
        }
        setMessages(messages) // back to before this message
        ctx.photos.length = first
        ctx.plans.length = first
        setAttached(attached)
        setText(message)
        setError(err instanceof Error ? err.message : String(err))
        break
      }
    }
    setBusy(false)
  }

  return (
    <div className="chat-app">
      <section className="chat-pane">
        <div className="chat-log">
          {messages.length === 0 && <p className="chat-hint">Describe a room, a layout or a change. Try: a 4 x 5 m living room with a sofa along the long wall.</p>}
          {items.map((l, i) =>
            l.kind === 'image' && 'render' in l ? (
              <button type="button" key={i} className="chat-thumb" aria-pressed={tab === 'photo' && viewing === l.render} aria-label={`Show render ${l.render + 1} in the viewport`} onClick={() => { setViewing(l.render); setTab('photo') }}>
                <img src={l.src} alt={l.alt} />
              </button>
            ) : l.kind === 'image' ? (
              <img key={i} className="chat-render" src={l.src} alt={l.alt} />
            ) : (
              <p key={i} className={`chat-line ${l.kind}`}>{l.text}</p>
            ),
          )}
          {busy && <p className="chat-line tool">Working…</p>}
          {error && <p className="chat-error" role="alert">{error}</p>}
        </div>
        {attached.length > 0 && (
          <div className="chat-photos">
            {attached.map(({ photo }, i) => (
              <button type="button" key={i} title="Remove this photo" onClick={() => setAttached(attached.filter((_, j) => j !== i))}>
                <img src={photo} alt={`Attached photo ${i + 1}`} />
              </button>
            ))}
          </div>
        )}
        <form
          className="chat-form"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            placeholder="Message Monarch"
            rows={2}
            aria-label="Message"
          />
          <label className="chat-attach" title="Attach a photo">
            Photo
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) setAttached([...attached, { photo: await photoDataUrl(file), plan: await photoDataUrl(file, PLAN_SIDE) }])
              }}
            />
          </label>
          <button type="submit" disabled={busy || !text.trim()}>Send</button>
        </form>
      </section>
      <div className="chat-stage">
        <div className="chat-iframe" ref={stage} />
        {count > 0 && (
          <div className="chat-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === '3d'} onClick={() => setTab('3d')}>3D</button>
            <button type="button" role="tab" aria-selected={tab === 'photo'} onClick={() => setTab('photo')}>Photoreal</button>
          </div>
        )}
        {/* Over the 3D view, not instead of it: the 3D page must keep its size, or its screenshots would break. */}
        {count > 0 && (
          <div className="chat-photo" hidden={tab !== 'photo'}>
            <img src={renders[Math.min(viewing, count - 1)].src} alt="Photoreal render, shown large" />
            <a href={renders[Math.min(viewing, count - 1)].src} download={`monarch-render-${Math.min(viewing, count - 1) + 1}.jpg`}>Download</a>
          </div>
        )}
      </div>
    </div>
  )
}
