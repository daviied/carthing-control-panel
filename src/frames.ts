import { link } from '#link'

/** Draws the pictures from the computer, and confirms each one. In sequence, or an older picture can replace a newer one. */
export function showFrames(canvas: () => HTMLCanvasElement | null, done: () => void): void {
  let drawing = Promise.resolve()
  link.onFrame((blob) => {
    if (!canvas()) return
    const ready = createImageBitmap(blob) // the next picture can start now
    ready.catch(() => {})
    drawing = drawing.then(async () => {
      try {
        const b = await ready, c = canvas()
        if (c) {
          if (c.width !== b.width || c.height !== b.height) { c.width = b.width; c.height = b.height }
          c.getContext('2d')!.drawImage(b, 0, 0)
        }
        b.close()
      } catch { /* a damaged picture */ }
      done()
    })
  })
}
