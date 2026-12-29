import { link } from '#link'
import { Song } from '../shared/types'
import { COLORS, Config, EMPTY_STATE, levelOf, PanelState, SLOTS, Target, targetName, Tile } from '../shared/types'
import { iconSvg } from '../shared/icons'
import './style.css'

const send = link.send

let config: Config | null = null
let state: PanelState = EMPTY_STATE
let song: Song | null = null
let songAt = 0 // when the position was correct
let art = ''
let showMusic = false
let page = 0
let dial: Target = 'master'
let asking: string | null = null
let updaters: (() => void)[] = []
let mixerKey = ''

const el = (tag: string, cls = '', html = ''): HTMLElement => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (html) e.innerHTML = html
  return e
}
const $ = (id: string): HTMLElement => document.getElementById(id)!
$('root').innerHTML = `<div id="app"><div id="tabs"></div><div id="grid"></div>
<div id="rail" role="button" aria-label="Mute the dial target"><div class="track"><div class="fill"></div><div class="ico"></div><div class="num"></div></div></div></div>
<div id="hud"><b></b><span></span></div><div id="toast"></div><div id="wait"></div>`

const timers: Record<string, number> = {}
const flash = (id: string, ms: number): void => {
  $(id).classList.add('show')
  clearTimeout(timers[id])
  timers[id] = window.setTimeout(() => $(id).classList.remove('show'), ms)
}
const toast = (text: string, error: boolean): void => {
  $('toast').textContent = text
  $('toast').classList.toggle('error', error)
  flash('toast', error ? 4000 : 1800)
}

const rate = (v: number | null): string => {
  if (v === null) return '–'
  const m = (v * 8) / 1e6
  return m >= 100 ? `${Math.round(m)} Mb/s` : m >= 1 ? `${m.toFixed(1)} Mb/s` : `${Math.round(m * 1000)} kb/s`
}
const setText = (e: HTMLElement, t: string): void => { if (e.textContent !== t) e.textContent = t }

function selectDial(t: Target): void {
  dial = dial === t && t !== 'master' ? 'master' : t
  update()
}

function buildTile(t: Tile): HTMLElement {
  const b = el('div', 'tile') // Chrome 69 does not lay out flex in a <button>
  b.setAttribute('role', 'button')
  b.style.setProperty('--c', t.color)
  b.style.gridColumn = String((t.slot % 4) + 1)
  b.style.gridRow = String(Math.floor(t.slot / 4) + 1)
  const top = el('div', 'top')
  const icon = el('div', 'icon', t.image ? '' : iconSvg(t.icon))
  if (t.image) {
    const img = el('img') as HTMLImageElement
    img.src = t.image
    icon.appendChild(img)
    icon.classList.add('image')
  }
  const label = el('div', 'label')
  label.textContent = t.label
  top.appendChild(icon)
  b.appendChild(top)
  b.appendChild(label)
  const a = t.action
  const value = (small = false): HTMLElement => { const v = el('div', small ? 'value small' : 'value'); top.appendChild(v); return v }
  const bar = (): HTMLElement => { const x = el('div', 'bar'); b.appendChild(x); return x }

  if (a.type === 'volume') {
    const v = value(), x = bar()
    updaters.push(() => {
      const l = levelOf(state.audio, a.target)
      setText(v, l ? (l.muted ? 'Mute' : String(l.volume)) : '–')
      x.style.transform = `scaleX(${l && !l.muted ? l.volume / 100 : 0})`
      b.classList.toggle('target', dial === a.target)
      b.classList.toggle('off', !l)
    })
    b.onclick = () => selectDial(a.target)
    return b
  }
  if (a.type === 'monitor') {
    const m = a.metric
    const v = value(m === 'net'), x = m === 'net' || m === 'clock' ? null : bar()
    updaters.push(() => {
      if (m === 'clock') {
        const d = new Date()
        setText(v, `${d.getHours()}:${('0' + d.getMinutes()).slice(-2)}`)
      } else if (m === 'net') {
        v.innerHTML = `↓ ${rate(state.sys.rx)}<br>↑ ${rate(state.sys.tx)}`
      } else {
        const n = state.sys[m]
        setText(v, n === null ? 'n/a' : m === 'temp' ? `${n}°` : `${n}%`)
        x!.style.transform = `scaleX(${(n || 0) / 100})`
      }
    })
    return b
  }
  if (a.type === 'nowplaying') {
    b.classList.add('song')
    const img = el('img', 'art') as HTMLImageElement
    img.onerror = () => { img.style.display = 'none' }
    b.insertBefore(img, top)
    if (link.standalone) b.onclick = () => setMusic(true)
    updaters.push(() => {
      setText(label, song ? `${song.title}${song.artist ? ' · ' + song.artist : ''}` : t.label)
      const src = song ? art : ''
      if (img.getAttribute('src') !== src) { img.setAttribute('src', src); img.style.display = src ? '' : 'none' }
    })
    return b
  }
  if (a.type === 'mute') {
    updaters.push(() => {
      const l = levelOf(state.audio, a.target)
      b.classList.toggle('active', !!l && l.muted)
      b.classList.toggle('off', !l)
    })
  }
  if (a.type === 'output' && a.device !== 'next') {
    updaters.push(() => b.classList.toggle('active', state.audio.outputs.some((o) => o.id === a.device && o.active)))
  }
  if (t.confirm) updaters.push(() => {
    b.classList.toggle('ask', asking === t.id)
    setText(label, asking === t.id ? 'Tap again' : t.label)
  })
  b.onclick = () => {
    if (t.confirm && asking !== t.id) {
      asking = t.id
      clearTimeout(timers.ask)
      timers.ask = window.setTimeout(() => { asking = null; update() }, 3000)
      return update()
    }
    asking = null
    b.classList.add('hit')
    setTimeout(() => b.classList.remove('hit'), 150)
    send('cp-press', { id: t.id })
    update()
  }
  return b
}

function mixerTiles(): Tile[] {
  const t = (target: Target, icon: string, color: string, slot: number): Tile =>
    ({ id: target, slot, label: targetName(target), icon, color, action: { type: 'volume', target } })
  const list = [t('master', 'volume-2', COLORS[2], 0)]
  if (state.audio.mic) list.push(t('mic', 'mic', COLORS[1], 1))
  for (const a of state.audio.apps) list.push(t('app:' + a.name, 'app-window', COLORS[4 + (list.length % 4)], list.length))
  return list.slice(0, SLOTS)
}
const mixerSignature = (): string => (!showMusic && config!.pages[page].kind === 'mixer' ? mixerTiles().map((t) => t.id).join('|') : '')

function message(text: string, button?: string): void {
  const e = el('div', 'empty')
  const p = el('p')
  p.textContent = text
  e.appendChild(p)
  if (button) {
    const b = el('button')
    b.textContent = button
    b.onclick = () => send('cp-editor')
    e.appendChild(b)
  }
  $('grid').appendChild(e)
}

function render(): void {
  updaters = []
  const grid = $('grid'), tabs = $('tabs')
  grid.innerHTML = ''
  tabs.innerHTML = ''
  if (!config) { message('Connecting to your computer…'); return update() }
  page = Math.min(page, config.pages.length - 1)
  // Always four places, so each tab stays below its preset button.
  for (let i = 0; i < 4; i++) {
    const b = el('button', i === page && !showMusic ? 'on' : '') as HTMLButtonElement
    b.textContent = config.pages[i] ? config.pages[i].name : ''
    b.disabled = !config.pages[i]
    b.onclick = () => go(i)
    tabs.appendChild(b)
  }
  // DeskThing keeps the fifth button, thus the corner opens the editor there. The desktop app uses it for music.
  const corner = el('button', 'gear' + (showMusic ? ' on' : ''), iconSvg(link.standalone ? 'music' : 'settings'))
  corner.setAttribute('aria-label', link.standalone ? 'Music' : 'Open the editor on the computer')
  corner.onclick = () => (link.standalone ? setMusic(!showMusic) : send('cp-editor'))
  tabs.appendChild(corner)

  if (showMusic) { buildMusic(grid); return update() }
  const p = config.pages[page]
  mixerKey = mixerSignature()
  const tiles = p.kind === 'mixer' ? mixerTiles() : p.tiles
  tiles.forEach((t) => grid.appendChild(buildTile(t)))
  if (!tiles.length) message('This page has no buttons.', 'Open the editor on your computer')
  update()
}

function update(): void {
  updaters.forEach((f) => f())
  const l = levelOf(state.audio, dial)
  const rail = $('rail')
  rail.classList.toggle('muted', !l || l.muted)
  ;(rail.querySelector('.fill') as HTMLElement).style.transform = `scaleY(${l ? l.volume / 100 : 0})`
  setText(rail.querySelector('.num') as HTMLElement, l ? String(l.volume) : '–')
  const icon = dial === 'mic' ? (l?.muted ? 'mic-off' : 'mic') : dial !== 'master' ? 'app-window' : l?.muted ? 'volume-x' : 'volume-2'
  const ico = rail.querySelector('.ico') as HTMLElement
  if (ico.dataset.icon !== icon) { ico.dataset.icon = icon; ico.innerHTML = iconSvg(icon) }
}

function setMusic(on: boolean): void {
  if (!config || showMusic === on) return
  showMusic = on
  render()
}

const clock = (s: number): string => `${Math.floor(s / 60)}:${('0' + Math.floor(s % 60)).slice(-2)}`
const position = (): number => {
  if (!song || song.position === null) return 0
  const p = song.position + (song.playing ? (Date.now() - songAt) / 1000 : 0)
  return song.duration ? Math.min(p, song.duration) : p
}
function buildMusic(grid: HTMLElement): void {
  const m = el('div', 'music', `<div class="cover"><img><div class="none">${iconSvg('music')}</div></div>
<div class="info"><div class="title"></div><div class="artist"></div><div class="album"></div>
<div class="seek"><div class="line"><div></div></div></div><div class="times"><span></span><span></span></div>
<div class="keys"><div role="button" aria-label="Previous">${iconSvg('skip-back')}</div><div role="button" class="play" aria-label="Play or pause"></div><div role="button" aria-label="Next">${iconSvg('skip-forward')}</div></div></div>`)
  grid.appendChild(m)
  const q = (s: string): HTMLElement => m.querySelector(s) as HTMLElement
  const keys = m.querySelectorAll('.keys > div')
  const media = (cmd: string): void => send('cp-media', { cmd })
  const toggle = (): void => {
    if (song) { song.position = Math.round(position()); songAt = Date.now(); song.playing = !song.playing }
    media('playpause')
    update()
  }
  ;(keys[0] as HTMLElement).onclick = () => media('prev')
  ;(keys[1] as HTMLElement).onclick = toggle
  ;(keys[2] as HTMLElement).onclick = () => media('next')
  q('.seek').onclick = (e) => {
    if (!song || !song.duration) return
    const r = q('.line').getBoundingClientRect()
    song.position = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * song.duration
    songAt = Date.now()
    send('cp-seek', { seconds: song.position })
    update()
  }
  const img = q('img') as HTMLImageElement
  let shown = ''
  updaters.push(() => {
    const src = song ? art : ''
    if (img.getAttribute('src') !== src) img.setAttribute('src', src)
    img.style.display = src ? '' : 'none'
    setText(q('.title'), song ? song.title : 'Nothing is playing')
    setText(q('.artist'), song ? song.artist : 'Start music on your computer')
    setText(q('.album'), song ? song.album : '')
    const known = !!song && !!song.duration && song.position !== null
    q('.seek').style.visibility = q('.times').style.visibility = known ? '' : 'hidden'
    if (known) {
      q('.line > div').style.transform = `scaleX(${position() / song!.duration!})`
      setText(m.querySelectorAll('.times span')[0] as HTMLElement, clock(position()))
      setText(m.querySelectorAll('.times span')[1] as HTMLElement, clock(song!.duration!))
    }
    const icon = song && song.playing ? 'pause' : 'play'
    if (shown !== icon) { shown = icon; keys[1].innerHTML = iconSvg(icon) }
  })
}

function go(i: number): void {
  if (!config || !config.pages[i] || (i === page && !showMusic)) return
  page = i
  showMusic = false
  asking = null
  render()
}

// Dial
let turned = 0
let sendTimer = 0
let hold = 0 // time until a server state can replace the local level
function turn(dir: number): void {
  if (!config) return
  const l = levelOf(state.audio, dial)
  if (!l) return toast(`${targetName(dial)} is not available`, true)
  const d = dir * config.dialStep
  l.volume = Math.max(0, Math.min(100, l.volume + d))
  if (d > 0) l.muted = false
  hold = Date.now() + 400
  turned += d
  if (!sendTimer) sendTimer = window.setTimeout(() => {
    sendTimer = 0
    send('cp-volume', { target: dial, delta: turned })
    turned = 0
  }, 50)
  showHud()
  update()
}
function showHud(): void {
  const l = levelOf(state.audio, dial)
  if (!l) return
  $('hud').children[0].textContent = l.muted ? 'Mute' : String(l.volume)
  $('hud').children[1].textContent = targetName(dial)
  flash('hud', 900)
}
const muteDial = (): void => send('cp-mute', { target: dial })
$('rail').onclick = muteDial

document.addEventListener('wheel', (e) => {
  e.preventDefault()
  // The Car Thing dial sends deltaX. A mouse wheel sends deltaY.
  const dir = e.deltaX ? Math.sign(e.deltaX) : -Math.sign(e.deltaY)
  if (dir) turn(dir)
}, { passive: false })
document.addEventListener('keydown', (e) => {
  const digit = /^Digit([1-4])$/.exec(e.code)
  const own = digit || e.code === 'Enter' || (link.standalone && (e.code === 'KeyM' || e.code === 'Escape'))
  if (!own) return
  e.preventDefault()
  if (e.repeat) return
  if (digit) go(+digit[1] - 1)
  else if (e.code === 'KeyM') setMusic(!showMusic)
  else if (e.code === 'Escape') { if (showMusic) setMusic(false); else go(0) }
  else if (showMusic) (document.querySelector('.play') as HTMLElement).click()
  else muteDial()
})
document.addEventListener('contextmenu', (e) => e.preventDefault())
// Buttons must not keep the focus, or a dial press also presses the last button.
document.addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur())

link.on('cp-config', (d) => { config = d; render() })
link.on('cp-state', (d) => {
  const local = levelOf(state.audio, dial)
  state = d
  if (local && Date.now() < hold) { const l = levelOf(state.audio, dial); if (l) { l.volume = local.volume; l.muted = local.muted } }
  if (dial.startsWith('app:') && !levelOf(state.audio, dial)) dial = 'master'
  if (config && mixerSignature() !== mixerKey) render()
  else update()
})
link.on('cp-toast', (d) => toast(d.text, d.error))
link.on('cp-song', (d) => { song = d; songAt = Date.now(); update() })
link.on('cp-art', (d) => { art = d || ''; update() })
link.on('cp-link', (text) => {
  const box = $('wait')
  box.textContent = text || ''
  box.style.display = text ? 'flex' : 'none'
})
link.onDown((down) => $('app').classList.toggle('down', down))
if (link.standalone) setInterval(() => { if (showMusic) update() }, 500)

const hello = (): void => send('cp-hello', { full: !config })
link.onUp(() => send('cp-hello', { full: true }))
render()
hello()
const retry = window.setInterval(() => (config ? clearInterval(retry) : hello()), 1500)
setInterval(hello, 10000)
setInterval(update, 5000) // clock
window.focus()
