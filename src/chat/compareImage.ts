// The browser side of compare_look: the photoreal render and the 3D scene side by side in one picture.
// One picture, not two, because the model is only shown the newest image in a conversation.

/** Height of the combined picture; each half is scaled to it. */
const HEIGHT = 512

async function load(url: string): Promise<HTMLImageElement> {
  const img = new Image()
  img.src = url
  await img.decode()
  return img
}

/** The render on the left and the scene on the right, each labelled, as a JPEG data: URL. */
export async function sideBySide(renderUrl: string, sceneUrl: string): Promise<string> {
  const [render, scene] = await Promise.all([load(renderUrl), load(sceneUrl)])
  const widthOf = (img: HTMLImageElement) => Math.round((img.naturalWidth / img.naturalHeight) * HEIGHT)
  const [left, right] = [widthOf(render), widthOf(scene)]
  const gap = 8
  const canvas = document.createElement('canvas')
  canvas.width = left + gap + right
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(render, 0, 0, left, HEIGHT)
  ctx.drawImage(scene, left + gap, 0, right, HEIGHT)
  ctx.font = 'bold 18px sans-serif'
  ctx.textBaseline = 'middle'
  for (const [text, x] of [['Photoreal render', 10], ['3D scene now', left + gap + 10]] as const) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)'
    ctx.fillRect(x - 4, 10, ctx.measureText(text).width + 16, 28)
    ctx.fillStyle = '#111111'
    ctx.fillText(text, x + 4, 25)
  }
  return canvas.toDataURL('image/jpeg', 0.85)
}
