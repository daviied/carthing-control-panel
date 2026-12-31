import { link } from '#link'
import { Camera, CameraPreset } from '../shared/types'
import { iconSvg } from '../shared/icons'

const el = (cls: string, html = ''): HTMLElement => { const e = document.createElement('div'); e.className = cls; if (html) e.innerHTML = html; return e }
const key = (cls: string, icon: string, label: string): HTMLElement => { const b = el(cls, iconSvg(icon)); b.setAttribute('role', 'button'); b.setAttribute('aria-label', label); return b }

interface Shot { data: string; error: string; at: number; asked: number }
let list: Camera[] = []
let note = ''
let presets: { id: string; presets: CameraPreset[] } | null = null
let known = false
const shots: Record<string, Shot> = {}
let shown: { id: string; paint: () => void }[] = [] // the cameras on the screen now
let large = false

const shot = (id: string): Shot => (shots[id] = shots[id] || { data: '', error: '', at: 0, asked: 0 })

/** Asks for the oldest picture. A new request waits for the last answer, so a slow console is not flooded. */
setInterval(() => {
  const now = Date.now()
  shown = shown.filter((s) => document.getElementById('cam-' + s.id))
  if (shown.filter((s) => now - shot(s.id).asked < 10000).length >= (large ? 1 : 2)) return
  const due = shown.map((s) => s.id).filter((id) => { const s = shot(id); return now - s.asked >= 10000 && now - s.at >= (s.error ? 3000 : large ? 250 : 3000) })
    .sort((a, b) => shot(a).at - shot(b).at)[0]
  if (!due) return
  shot(due).asked = now
  link.send('cp-cam-get', { id: due, size: large ? 'large' : 'small' })
}, 100)

link.on('cp-cam-pic', (d: { id: string; data: string; error: string }) => {
  const s = shot(d.id)
  s.asked = 0
  s.at = Date.now()
  s.error = d.error
  if (d.data) s.data = d.data
  shown.filter((x) => x.id === d.id).forEach((x) => x.paint())
})

function picture(c: Camera): HTMLElement {
  const box = el('cam-pic', '<img><p></p><span></span>')
  box.id = 'cam-' + c.id
  const img = box.querySelector('img') as HTMLImageElement, p = box.querySelector('p')!, name = box.querySelector('span')!
  name.textContent = c.name
  const paint = (): void => {
    const s = shot(c.id)
    if (s.data && img.getAttribute('src') !== s.data) img.setAttribute('src', s.data)
    img.style.display = s.data ? '' : 'none'
    box.classList.toggle('old', !!s.error || !c.online)
    p.textContent = !c.online ? 'Not connected' : s.error || (s.data ? '' : 'Loading…')
  }
  if (c.online) shown.push({ id: c.id, paint })
  paint()
  return box
}

/** All cameras, if id is empty. Returns false if the camera does not exist. */
export function buildCameras(grid: HTMLElement, id: string, open: (id: string) => void, back: (() => void) | null): void {
  shown = []
  const text = (t: string): void => { const e = el('empty', '<p></p>'); e.firstChild!.textContent = t; grid.appendChild(e) }
  if (!known) return text('Loading the cameras…')
  if (!list.length) return text(note || 'No cameras. Connect UniFi Protect in the editor on your computer.')
  if (!id) {
    large = false
    const n = Math.min(list.length, 12), cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4
    const box = el('cams')
    box.style.gridTemplateColumns = `repeat(${cols}, 1fr)`
    box.style.gridTemplateRows = `repeat(${Math.ceil(n / cols)}, 1fr)`
    list.slice(0, 12).forEach((c) => {
      const b = picture(c)
      b.setAttribute('role', 'button')
      b.onclick = () => open(c.id)
      box.appendChild(b)
    })
    grid.appendChild(box)
    return
  }
  const c = list.filter((x) => x.id === id)[0]
  if (!c) return text('This camera does not exist now')
  large = true
  const box = el('cam' + (c.ptz ? ' ptz' : '')), main = el('cam-main'), pic = picture(c)
  main.appendChild(pic)
  if (back) { const b = key('cam-back', 'arrow-left', 'Back'); b.onclick = back; pic.appendChild(b) }
  box.appendChild(main)
  if (c.ptz) {
    const send = (p: object): void => link.send('cp-ptz', { id: c.id, ...p })
    // The camera moves until the finger goes up.
    const repeat = (b: HTMLElement, p: object): HTMLElement => {
      let timer = 0
      const stop = (): void => {
        if (!timer) return
        clearInterval(timer)
        timer = 0
        b.classList.remove('hit')
        send({ op: 'stop' })
      }
      b.addEventListener('pointerdown', () => {
        stop()
        b.classList.add('hit')
        send(p)
        // Rendering can remove the button during a hold.
        timer = window.setInterval(() => (document.contains(b) ? send(p) : stop()), 300)
      })
      for (const t of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(t, stop)
      return b
    }
    const side = el('cam-keys'), pad = el('pad')
    const home = key('home', 'house', 'Home position')
    home.onclick = () => send({ op: 'goto', slot: -1 })
    pad.appendChild(repeat(key('up', 'chevron-up', 'Up'), { op: 'move', x: 0, y: -1 }))
    pad.appendChild(repeat(key('left', 'chevron-left', 'Left'), { op: 'move', x: -1, y: 0 }))
    pad.appendChild(home)
    pad.appendChild(repeat(key('right', 'chevron-right', 'Right'), { op: 'move', x: 1, y: 0 }))
    pad.appendChild(repeat(key('down', 'chevron-down', 'Down'), { op: 'move', x: 0, y: 1 }))
    side.appendChild(pad)
    const zoom = el('zoom')
    zoom.appendChild(repeat(key('out', 'zoom-out', 'Zoom out'), { op: 'zoom', in: false }))
    zoom.appendChild(repeat(key('in', 'zoom-in', 'Zoom in'), { op: 'zoom', in: true }))
    side.appendChild(zoom)
    box.appendChild(side)
    const row = el('presets')
    if (presets && presets.id === c.id) presets.presets.forEach((p) => {
      const b = el('')
      b.setAttribute('role', 'button')
      b.textContent = p.name
      b.onclick = () => send({ op: 'goto', slot: p.slot })
      row.appendChild(b)
    })
    main.appendChild(row)
    if (!presets || presets.id !== c.id) link.send('cp-cam-open', { id: c.id })
  }
  grid.appendChild(box)
}

/** Calls fn after the list changes. */
export function onCameras(fn: () => void): void {
  link.on('cp-cams', (d: { state: string; message: string; cameras: Camera[] }) => {
    const text = d.state === 'connecting' ? 'Connecting to UniFi Protect…' : d.state === 'error' ? d.message : ''
    if (known && text === note && JSON.stringify(d.cameras) === JSON.stringify(list)) return
    known = true
    list = d.cameras
    note = text
    fn()
  })
  link.on('cp-cam-presets', (d) => { presets = d; if (d.presets.length) fn() })
}
/** The presets can change in the Protect app, so read them again for each open. */
export const forgetPresets = (): void => { presets = null }
