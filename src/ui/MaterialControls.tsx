import { useId, useState } from 'react'
import { useStore } from '../store'
import { applyFloorPattern, applyPreset, matchingPreset, PRESETS, type FloorPattern, type Material } from '../model/materials'
import { LengthControl, type LengthRange } from './LengthControl'

const FLOOR_PATTERNS: { id: FloorPattern; label: string }[] = [
  { id: 'planks', label: 'Planks' },
  { id: 'tiles', label: 'Tiles' },
]

const INCH = 0.0254
const TILE_RANGE: LengthRange = {
  metric: { min: 0.1, max: 5, step: 0.05 },
  imperial: { min: 4 * INCH, max: 192 * INCH, step: INCH },
}

interface Props {
  material: Material
  onChange: (material: Material) => void
  /** Names the surface when a panel has more than one, e.g. "Floor". */
  title?: string
}

/** Preset, colour, PBR sliders and photo-texture picker for one material. */
export function MaterialControls({ material, onChange, title = 'Material' }: Props) {
  const texture = useStore((s) => (material.textureId ? s.textures[material.textureId] : undefined))
  const addTexture = useStore((s) => s.addTexture)
  const [error, setError] = useState<string | null>(null)
  const colorId = useId()
  const preset = matchingPreset(material)
  const patch = (p: Partial<Material>) => onChange({ ...material, ...p })

  const floor = title === 'Floor'
  const onFile = async (file: File | undefined) => {
    if (!file) return
    setError(null)
    try {
      // White tint, so the photo shows in its own colours. A photo replaces any built-in pattern.
      patch({ textureId: await addTexture(file), color: '#ffffff', pattern: null })
    } catch {
      setError(`Couldn't read "${file.name}" as an image.`)
    }
  }

  return (
    <div className="material-controls" data-testid={`material-${title.toLowerCase()}`}>
      <h3>{title}</h3>
      <div className="swatches" role="radiogroup" aria-label="Material preset">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            role="radio"
            aria-checked={preset === p}
            aria-label={p.name}
            title={p.name}
            className={preset === p ? 'swatch active' : 'swatch'}
            style={{ background: p.color }}
            onClick={() => onChange(applyPreset(material, p))}
          />
        ))}
      </div>
      {floor && (
        <div className="row" role="radiogroup" aria-label="Floor pattern">
          {FLOOR_PATTERNS.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={material.pattern === p.id}
              aria-label={p.label}
              className={material.pattern === p.id ? 'active' : undefined}
              onClick={() => onChange(applyFloorPattern(material, p.id))}
            >
              {p.label}
            </button>
          ))}
          {material.pattern && (
            <button type="button" onClick={() => onChange(applyFloorPattern(material, null))}>
              Plain
            </button>
          )}
        </div>
      )}
      <p className="hint" data-testid="material-name">
        {texture
          ? `Photo: ${texture.name}`
          : material.pattern === 'planks'
            ? 'Planks'
            : material.pattern === 'tiles'
              ? 'Tiles'
              : (preset?.name ?? 'Custom')}
      </p>

      <div className="field-row">
        <label htmlFor={colorId}>{texture || material.pattern ? 'Tint' : 'Color'}</label>
        <input id={colorId} type="color" value={material.color} onChange={(e) => patch({ color: e.target.value })} />
        <code>{material.color}</code>
      </div>
      <UnitSlider label="Roughness" value={material.roughness} onChange={(roughness) => patch({ roughness })} />
      <UnitSlider label="Metalness" value={material.metalness} onChange={(metalness) => patch({ metalness })} />

      <div className="row">
        <label className="button">
          {texture ? 'Replace photo…' : 'Use a photo…'}
          <input
            type="file"
            accept="image/*"
            hidden
            data-testid="texture-input"
            onChange={(e) => {
              onFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </label>
        {texture && <button onClick={() => patch({ textureId: null })}>Remove</button>}
      </div>
      {error && <p className="error">{error}</p>}
      {texture && (
        <LengthControl
          label="Photo covers"
          value={material.tileSize}
          range={TILE_RANGE}
          onChange={(tileSize) => patch({ tileSize })}
        />
      )}
    </div>
  )
}

function UnitSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const id = useId()
  return (
    <div className="field-row">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <code>{value.toFixed(2)}</code>
    </div>
  )
}
