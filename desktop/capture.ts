// Runs in a hidden window. It reads a window of the computer and makes small JPEG pictures for the Car Thing.
import { ipcRenderer } from 'electron'
import { GRID_H, GRID_W, MotionFinder } from '../shared/motion'

const W = 800, H = 480, FPS = 20
declare const MediaStreamTrackProcessor: new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: ReadableStream<VideoFrame> }

let frame: VideoFrame | null = null // the newest one
let fresh = false
let flying = 0 // pictures that the Car Thing did not confirm yet
let sent = 0
let busy = false
let size = ''
let looked = 0
let whole = false
const finder = new MotionFinder()
const out = new OffscreenCanvas(W, H), ctx = out.getContext('2d', { alpha: false })!
const small = new OffscreenCanvas(GRID_W, GRID_H), look = small.getContext('2d', { alpha: false, willReadFrequently: true })!

/** The Car Thing sets the speed: at most two pictures are on the way. */
async function pump(): Promise<void> {
  if (!frame || !fresh || busy || flying > 1 || performance.now() - sent < 1000 / FPS - 4) return
  busy = true
  fresh = false
  try {
    const a = (!whole && finder.area) || { x: 0, y: 0, w: 1, h: 1 }, fw = frame.displayWidth, fh = frame.displayHeight
    const sw = a.w * fw, sh = a.h * fh, k = Math.min(W / sw, H / sh)
    const w = Math.max(2, Math.round(sw * k)), h = Math.max(2, Math.round(sh * k))
    if (out.width !== w || out.height !== h) { out.width = w; out.height = h }
    ctx.drawImage(frame, a.x * fw, a.y * fh, sw, sh, 0, 0, w, h)
    sent = performance.now()
    flying++
    const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.6 })
    ipcRenderer.send('video-frame', new Uint8Array(await blob.arrayBuffer()))
  } catch (e) { flying = Math.max(0, flying - 1); console.warn('Video:', (e as Error).message) } finally { busy = false }
}

function search(f: VideoFrame): void {
  const now = performance.now(), s = `${f.displayWidth}x${f.displayHeight}`
  if (s !== size) { size = s; finder.reset() }
  if (whole || finder.done || now - looked < 120) return
  looked = now
  look.drawImage(f, 0, 0, GRID_W, GRID_H)
  const d = look.getImageData(0, 0, GRID_W, GRID_H).data, gray = new Uint8Array(GRID_W * GRID_H)
  for (let i = 0; i < gray.length; i++) gray[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8
  if (finder.add(gray, now)) fresh = true
}

ipcRenderer.on('start', async (_e, id: string) => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: id, maxWidth: 1920, maxHeight: 1200, maxFrameRate: FPS } } } as any)
    const track = stream.getVideoTracks()[0]
    const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
    ipcRenderer.send('video-on')
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      frame?.close()
      frame = value
      fresh = true
      search(value)
      void pump()
    }
    ipcRenderer.send('video-end', '')
  } catch (e) { ipcRenderer.send('video-end', (e as Error).message || 'The window cannot be copied') }
})
ipcRenderer.on('ack', () => { flying = Math.max(0, flying - 1); void pump() })
ipcRenderer.on('fresh', () => { flying = 0; fresh = true; void pump() })
ipcRenderer.on('crop', (_e, all: boolean) => { whole = all; finder.reset(); fresh = true; void pump() })
setInterval(() => { if (flying && performance.now() - sent > 2000) flying = 0; void pump() }, 40)
