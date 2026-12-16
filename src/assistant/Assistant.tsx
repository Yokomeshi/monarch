import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { photoDataUrl } from '../ai/falClient'
import { AgentError, converse, PLAN_CAPTION, RENDER_CAPTION, type Block, type Message } from '../chat/agentLoop'
import { detectRooms } from '../model/rooms'
import type { Vec2 } from '../model/walls'
import { useStore } from '../store'
import { runAssistantTool, type AssistantContext } from './tools'
import './assistant.css'

/** Largest side of the copy of a photo kept for reading floor plans: the size the plan reader works at. */
const PLAN_SIDE = 1600
/** Building a plan takes a reading, the walls, the furniture and a look: more rounds than a small edit. */
const MAX_STEPS = 16

const TOOL_LABELS: Record<string, string> = {
  get_scene: 'Reading the model',
  add_walls: 'Adding walls',
  update_wall: 'Changing a wall',
  move_wall: 'Moving a wall',
  delete_wall: 'Removing a wall',
  paint_walls: 'Painting walls',
  add_opening: 'Adding an opening',
  update_opening: 'Changing an opening',
  delete_opening: 'Removing an opening',
  add_furniture: 'Adding furniture',
  update_furniture: 'Changing furniture',
  delete_furniture: 'Removing furniture',
  set_room_finish: 'Changing a floor or ceiling',
  set_sun: 'Setting the sun',
  read_floor_plan: 'Reading the floor plan',
  trace_plan: 'Tracing the walls on the plan',
  build_plan: 'Building the walls from the plan',
  look: 'Checking the result',
  render_photoreal: 'Making a photoreal picture (about 20 seconds)',
}

type Line = { kind: 'user' | 'assistant' | 'tool'; text: string } | { kind: 'image'; src: string; alt: string; plan?: number }

/** What the panel shows for a message: what was said, a line for each tool used, and the pictures meant for the user. */
function lines(message: Message, i: number, all: Message[]): Line[] {
  if (typeof message.content === 'string') return [{ kind: message.role, text: message.content }]
  // The tool calls these results answer, to know which photo a plan reading is of.
  const calls = all[i - 1]?.content
  return message.content.flatMap((b: Block): Line[] => {
    if (b.type === 'text' && b.text.trim()) return [{ kind: message.role, text: b.text }]
    if (b.type === 'tool_use') return [{ kind: 'tool', text: TOOL_LABELS[b.name] ?? 'Working' }]
    // A tool that refused: the model usually tries again, but the user should see what went wrong.
    if (b.type === 'tool_result' && b.is_error && typeof b.content === 'string') return [{ kind: 'tool', text: `Did not work: ${b.content}` }]
    // A render or a plan reading is for the user too. What `look` returns is only for the model.
    if (b.type === 'tool_result' && Array.isArray(b.content)) {
      const caption = b.content.find((c) => c.type === 'text' && (c.text === RENDER_CAPTION || c.text === PLAN_CAPTION))
      if (!caption || caption.type !== 'text') return []
      const alt = caption.text === RENDER_CAPTION ? 'Photoreal render of the view' : 'Floor plan with what was found'
      const call = Array.isArray(calls) ? calls.find((c) => c.type === 'tool_use' && c.id === b.tool_use_id) : undefined
      const plan = caption.text === PLAN_CAPTION && call?.type === 'tool_use' ? Number(call.input.photo) : undefined
      return b.content.flatMap((c): Line[] => (c.type === 'image' ? [{ kind: 'image', src: `data:${c.source.media_type};base64,${c.source.data}`, alt, plan }] : []))
    }
    return []
  })
}

/** The conversation as text, for reporting a problem: every tool call and what it returned, with pictures left out. */
export function logOf(messages: Message[]): string {
  const text = (content: string | Block[]): string =>
    typeof content === 'string'
      ? content
      : content
          .map((b) => {
            if (b.type === 'text') return b.text
            if (b.type === 'image') return '(picture)'
            if (b.type === 'tool_use') return `CALL ${b.name} ${JSON.stringify(b.input)}`
            if (b.type === 'tool_result') return `RESULT${b.is_error ? ' (error)' : ''} ${text(b.content)}`
            return '' // the model's own reasoning, and any block not known here
          })
          .filter(Boolean)
          .join('\n')
  return messages.map((m) => `--- ${m.role}\n${text(m.content)}`).join('\n')
}

/** The model writes **bold** even when asked not to, so it is shown as bold. */
function rich(text: string): ReactNode {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>))
}

/** The assistant: a chat that edits the same model as the editor's own tools. */
/** A photo waiting to go with the next message: the usual size, a larger one for reading floor plans, and the centre of the room it was pinned to. */
interface Attached {
  photo: string
  plan: string
  room?: Vec2
}

/** How a pinned photo is introduced to the model: by the number get_scene gives the room. */
function pinnedTo(room: Vec2 | undefined): string {
  if (!room) return ''
  const rooms = detectRooms(useStore.getState().walls)
  const nearest = rooms.reduce((best, r, i) => (Math.hypot(r.centre.x - room.x, r.centre.z - room.z) < Math.hypot(rooms[best].centre.x - room.x, rooms[best].centre.z - room.z) ? i : best), 0)
  return rooms.length ? `, taken in room ${nearest + 1}` : ''
}

export function Assistant() {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Photos waiting to go with the next message: the usual size, and a larger one for reading floor plans.
  const [attached, setAttached] = useState<Attached[]>([])
  // The attached photo waiting for the user to click the room it shows.
  const [pinning, setPinning] = useState<number | null>(null)
  const walls = useStore((s) => s.walls)
  const hasRooms = useMemo(() => detectRooms(walls).length > 0, [walls])
  useEffect(() => {
    if (pinning === null) return
    useStore.getState().selectRoom(null)
    return useStore.subscribe((s) => {
      const room = s.selectedRoomId && detectRooms(s.walls).find((r) => r.id === s.selectedRoomId)
      if (!room) return
      setAttached((photos) => photos.map((a, i) => (i === pinning ? { ...a, room: room.centre } : a)))
      setPinning(null)
    })
  }, [pinning])
  const [enlarged, setEnlarged] = useState<string | null>(null)
  // The plan picture whose walls are being reviewed, and a count that redraws it when a wall is clicked.
  const [reviewing, setReviewing] = useState<{ src: string; photo: number } | null>(null)
  const [, setClicks] = useState(0)
  const ctx = useMemo<AssistantContext>(() => ({ password: '', photos: [], plans: [], renders: 0, readings: new Map(), finishOnly: false }), [])
  const log = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => messages.flatMap(lines), [messages])
  // Only the newest picture of a plan matches the walls kept from its last reading.
  const newestPlan = [...shown].reverse().find((l) => l.kind === 'image' && l.plan !== undefined)
  // How long the step under way has taken. A reply that writes out a whole plan's walls can take a minute.
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    setSeconds(0)
    if (!busy) return
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [busy, messages.length])
  // After the user's message or a tool's result, the next thing awaited is the model's reply.
  const status = messages.at(-1)?.role === 'assistant' ? 'Working' : 'Waiting for Claude'

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [shown.length, busy])

  async function send() {
    const message = text.trim()
    if (!message || busy) return
    // Each photo is numbered, so the model can say which one it means.
    const first = ctx.photos.length
    const content: Block[] = [
      ...attached.flatMap(({ photo, room }, i): Block[] => [
        { type: 'text', text: `Photo ${first + i + 1}${pinnedTo(room)}:` },
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: photo.split(',')[1] ?? '' } },
      ]),
      { type: 'text', text: message },
    ]
    setText('')
    setAttached([])
    setError('')
    setBusy(true)
    ctx.password = useStore.getState().accessPassword
    ctx.photos.push(...attached.map((a) => a.photo))
    ctx.plans.push(...attached.map((a) => a.plan))
    ctx.renders = 0
    // Pinned room photo → finish-match only for this turn (no wall deletes/moves).
    ctx.finishOnly = attached.some((a) => a.room)
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const conversation = { password: ctx.password, app: 'editor' as const, maxSteps: MAX_STEPS, runTool: (name: string, input: Record<string, unknown>) => runAssistantTool(name, input, ctx) }
          const { messages: done, stoppedEarly, stopReason } = await converse(messages, attached.length ? content : message, conversation, setMessages)
          setMessages(done)
          if (stoppedEarly) setError('Stopped after many steps. Send another message to continue.')
          // A reply cut off for length, or an empty one, would otherwise end in silence.
          else if (stopReason === 'max_tokens') setError('The reply was too long and was cut off. Ask for a smaller step.')
          else if (lines(done[done.length - 1], done.length - 1, done).length === 0) setError(`Claude stopped without answering${stopReason ? ` (${stopReason})` : ''}. Send "continue" to carry on.`)
          break
        } catch (err) {
          if (err instanceof AgentError && err.status === 401 && attempt === 0) {
            const entered = window.prompt('Enter the access password')
            if (entered) {
              ctx.password = entered
              useStore.getState().setAccessPassword(entered)
              continue
            }
          }
          // Back to before this message. Changes already made to the model stay, and can be undone.
          setMessages(messages)
          ctx.photos.length = first
          ctx.plans.length = first
          setAttached(attached)
          setText(message)
          setError(err instanceof Error ? err.message : String(err))
          break
        }
      }
    } finally {
      ctx.finishOnly = false
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" className="assistant-open" onClick={() => setOpen(true)}>
        Assistant
      </button>
    )
  }
  return (
    <>
      <section className="assistant" aria-label="Assistant">
        <header>
          <span>Assistant</span>
          {messages.length > 0 && (
            <a className="assistant-copy" download="monarch-assistant-log.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(logOf(messages))}`} title="Save everything the assistant did, as a text file, to report a problem">
              Save log
            </a>
          )}
          <button type="button" onClick={() => setOpen(false)} aria-label="Close the assistant">
            ×
          </button>
        </header>
        <div className="assistant-log" ref={log}>
          {shown.length === 0 && (
            <p className="assistant-hint">
              Ask for a change, or attach a floor plan or photos of the place. Try: a 4 x 5 m living room with a sofa on the long wall. Whatever I change, you can adjust by hand or undo.
            </p>
          )}
          {shown.map((l, i) =>
            l.kind === 'image' && l === newestPlan && ctx.readings.get(l.plan!)?.plan ? (
              <button type="button" key={i} className="assistant-picture" onClick={() => setReviewing({ src: l.src, photo: l.plan! })} aria-label="Review the walls found">
                <img src={l.src} alt={l.alt} />
                <span>Click to review the walls{ctx.readings.get(l.plan!)!.excluded.size > 0 && ` · ${ctx.readings.get(l.plan!)!.excluded.size} left out`}</span>
              </button>
            ) : l.kind === 'image' ? (
              <button type="button" key={i} className="assistant-picture" onClick={() => setEnlarged(l.src)} aria-label={`Enlarge: ${l.alt}`}>
                <img src={l.src} alt={l.alt} />
              </button>
            ) : (
              <p key={i} className={`assistant-line from-${l.kind}`}>
                {l.kind === 'assistant' ? rich(l.text) : l.text}
              </p>
            ),
          )}
          {busy && <p className="assistant-line from-tool">{status}… {seconds > 2 && `${seconds} s`}</p>}
          {error && (
            <p className="assistant-error" role="alert">
              {error}
            </p>
          )}
        </div>
        {attached.length > 0 && (
          <div className="assistant-photos">
            {attached.map(({ photo, room }, i) => (
              <div key={i}>
                <button
                  type="button"
                  title="Remove this photo"
                  onClick={() => {
                    setPinning(null)
                    setAttached(attached.filter((_, j) => j !== i))
                  }}
                >
                  <img src={photo} alt={`Attached photo ${i + 1}`} />
                </button>
                {hasRooms && (
                  <button type="button" className="assistant-pin" aria-pressed={pinning === i} title="Say which room this photo shows" onClick={() => setPinning(pinning === i ? null : i)}>
                    {pinning === i ? 'Click a room' : room ? 'Pinned' : 'Pin'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {pinning !== null && <p className="assistant-pinning">Click the floor of the room photo {pinning + 1} shows.</p>}
        <form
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
            placeholder="Ask for a change"
            rows={2}
            aria-label="Message to the assistant"
          />
          <label className="assistant-attach" title="Attach a floor plan or a photo">
            Photo
            <input
              type="file"
              accept="image/*"
              hidden
              data-testid="assistant-photo"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) setAttached([...attached, { photo: await photoDataUrl(file), plan: await photoDataUrl(file, PLAN_SIDE) }])
              }}
            />
          </label>
          <button type="submit" disabled={busy || !text.trim()}>
            Send
          </button>
        </form>
      </section>
      {reviewing &&
        (() => {
          const { walls, size, excluded } = ctx.readings.get(reviewing.photo)!
          return (
            <div className="assistant-review" role="dialog" aria-label="Review the walls found">
              <p>
                Click a wall to leave it out of the model. {excluded.size} left out.
                <button type="button" onClick={() => setReviewing(null)}>
                  Done
                </button>
              </p>
              <figure>
                <img src={reviewing.src} alt="The plan with the walls found" />
                <svg viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none">
                  {walls.map(({ start, end, thickness }, i) => {
                    // Wide enough to click, however thin the wall is drawn.
                    const half = Math.max(thickness, 14) / 2
                    const across = start.y === end.y
                    const out = excluded.has(i + 1)
                    return (
                      <rect
                        key={i}
                        role="button"
                        aria-label={`Wall ${i + 1}`}
                        aria-pressed={out}
                        className={out ? 'out' : undefined}
                        x={across ? start.x : start.x - half}
                        y={across ? start.y - half : start.y}
                        width={across ? end.x - start.x : 2 * half}
                        height={across ? 2 * half : end.y - start.y}
                        onClick={() => {
                          if (!excluded.delete(i + 1)) excluded.add(i + 1)
                          setClicks((n) => n + 1)
                        }}
                      />
                    )
                  })}
                </svg>
              </figure>
            </div>
          )
        })()}
      {enlarged && (
        <div className="assistant-enlarged" role="dialog" aria-label="Picture, enlarged">
          <img src={enlarged} alt="The picture, enlarged" />
          <div>
            <a href={enlarged} download="monarch-picture.jpg">
              Download
            </a>
            <button type="button" onClick={() => setEnlarged(null)}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  )
}
