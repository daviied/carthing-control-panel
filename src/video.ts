import { link } from '#link'
import { Song, VideoState } from '../shared/types'
import { iconSvg } from '../shared/icons'

interface Player { song: () => Song | null; position: () => number; toggle: () => void; seek: (s: number) => void }

const send = (op: string, more: object = {}): void => link.send('cp-video', { op, ...more })
const clock = (s: number): string => `${Math.floor(s / 60)}:${('0' + Math.floor(s % 60)).slice(-2)}`

let box: HTMLElement | null = null
let player: Player
let now: VideoState = { state: 'off' }
let timer = 0
export const videoOpen = (): boolean => box !== null

const q = (s: string): HTMLElement => box!.querySelector(s) as HTMLElement

export function openVideo(p: Player): void {
  if (box) return
  player = p
  box = document.createElement('div')
  box.id = 'video'
  box.innerHTML = `<canvas width="800" height="480"></canvas><div class="text"></div><div class="list"></div>
<div class="bar top"><div class="k close" role="button" aria-label="Close the video">${iconSvg('x')}</div><div class="name"></div><div class="t whole" role="button"></div><div class="t other" role="button">Other window</div></div>
<div class="bar bottom"><div class="k back" role="button" aria-label="Back 10 seconds">−10</div><div class="k play" role="button" aria-label="Play or pause"></div><div class="k next" role="button" aria-label="Forward 10 seconds">+10</div>
<div class="seek"><div class="line"><div></div></div></div><div class="time"></div></div>`
  document.body.appendChild(box)
  q('.close').onclick = closeVideo
  q('.whole').onclick = () => { send('whole', { on: !now.whole }); controls() }
  q('.other').onclick = () => send('list')
  q('.play').onclick = () => { player.toggle(); controls() }
  const jump = (d: number): void => { const s = player.song(); if (s) player.seek(Math.max(0, Math.min(s.duration || 1e9, player.position() + d))); controls() }
  q('.back').onclick = () => jump(-10)
  q('.next').onclick = () => jump(10)
  q('.seek').onclick = (e) => {
    const s = player.song(), r = q('.line').getBoundingClientRect()
    if (s && s.duration) player.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * s.duration)
    controls()
  }
  q('canvas').onclick = () => (box!.classList.contains('controls') ? box!.classList.remove('controls') : controls())
  now = { state: 'waiting' }
  send('start')
  paint()
}

function controls(): void {
  if (!box) return
  box.classList.add('controls')
  clearTimeout(timer)
  timer = window.setTimeout(() => box && box.classList.remove('controls'), 4000)
  videoTick()
}

export function closeVideo(): void {
  if (!box) return
  box.parentNode!.removeChild(box)
  box = null
  send('stop')
}

function paint(): void {
  if (!box) return
  const on = now.state === 'on', list = q('.list')
  box.className = (box.classList.contains('controls') ? 'controls ' : '') + now.state
  q('.text').textContent = on || now.state === 'list' ? '' : now.message || 'Starting the video…'
  q('.name').textContent = now.state === 'list' ? 'Select the video' : now.name || ''
  q('.whole').textContent = now.whole ? 'Only the video' : 'Whole window'
  list.innerHTML = ''
  for (const w of (now.state === 'list' && now.windows) || []) {
    const b = document.createElement('div'), img = document.createElement('img'), s = document.createElement('span')
    b.setAttribute('role', 'button')
    if (w.image) img.src = w.image
    s.textContent = w.name
    b.appendChild(img)
    b.appendChild(s)
    b.onclick = () => send('use', { id: w.id })
    list.appendChild(b)
  }
  videoTick()
}

/** Time and the play button */
export function videoTick(): void {
  if (!box) return
  const s = player.song(), known = !!s && !!s.duration && s.position !== null, icon = s && s.playing ? 'pause' : 'play', play = q('.play')
  if (play.dataset.icon !== icon) { play.dataset.icon = icon; play.innerHTML = iconSvg(icon) }
  q('.bottom').style.display = s ? '' : 'none'
  for (const k of ['.seek', '.time', '.back', '.next']) q(k).style.visibility = known ? '' : 'hidden'
  if (!known) return
  q('.line > div').style.transform = `scaleX(${player.position() / s!.duration!})`
  q('.time').textContent = `${clock(player.position())} / ${clock(s!.duration!)}`
}

link.on('cp-video', (s: VideoState) => {
  if (!box) return
  const before = now.state
  now = s
  if (s.state === 'off') {
    const message = s.message
    box.parentNode!.removeChild(box)
    box = null
    if (message) window.dispatchEvent(new CustomEvent('cp-note', { detail: message }))
    return
  }
  if (s.state === 'starting' || s.state === 'waiting') { const c = q('canvas') as HTMLCanvasElement; c.getContext('2d')!.clearRect(0, 0, c.width, c.height) }
  paint()
  if (s.state === 'on' && before !== 'on') controls()
})

let drawing = Promise.resolve()
link.onFrame((blob) => {
  if (!box) return
  // In sequence, or an older picture can replace a newer one.
  drawing = drawing.then(async () => {
    try {
      const b = await createImageBitmap(blob)
      if (box) {
        const c = q('canvas') as HTMLCanvasElement
        if (c.width !== b.width || c.height !== b.height) { c.width = b.width; c.height = b.height }
        c.getContext('2d')!.drawImage(b, 0, 0)
      }
      b.close()
    } catch { /* a damaged picture */ }
    if (box) send('ack')
  })
})
setInterval(() => { if (box) send('keep') }, 3000)
link.onUp(() => { if (box) send('keep', { fresh: true }) })
