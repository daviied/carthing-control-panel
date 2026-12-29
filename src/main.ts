import { DeskThing } from '@deskthing/client'
import { DEVICE_CLIENT } from '@deskthing/types'
import { COLORS, Config, EMPTY_STATE, levelOf, PanelState, SLOTS, Target, targetName, Tile } from '../shared/types'
import { iconSvg } from '../shared/icons'
import './style.css'

const send = (type: string, payload: unknown = {}): void => DeskThing.send({ type, payload } as any)
// These controls are for the panel. The back button and the settings button keep their DeskThing functions.
DeskThing.overrideKeys(['wheel', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Enter'])

let config: Config | null = null
let state: PanelState = EMPTY_STATE
let song: { track_name?: string; artist?: string; thumbnail?: string | null; is_playing?: boolean } | null = null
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
<div id="hud"><b></b><span></span></div><div id="toast"></div>`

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
    const art = el('img', 'art') as HTMLImageElement
    art.onerror = () => { art.style.display = 'none' }
    b.insertBefore(art, top)
    updaters.push(() => {
      setText(label, song?.track_name ? `${song.track_name}${song.artist ? ' · ' + song.artist : ''}` : t.label)
      const src = song?.thumbnail ? DeskThing.formatImageUrl(song.thumbnail) : ''
      if (art.getAttribute('src') !== src) { art.setAttribute('src', src); art.style.display = src ? '' : 'none' }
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
const mixerSignature = (): string => (config!.pages[page].kind === 'mixer' ? mixerTiles().map((t) => t.id).join('|') : '')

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
    const b = el('button', i === page ? 'on' : '') as HTMLButtonElement
    b.textContent = config.pages[i] ? config.pages[i].name : ''
    b.disabled = !config.pages[i]
    b.onclick = () => go(i)
    tabs.appendChild(b)
  }
  const gear = el('button', 'gear', iconSvg('settings'))
  gear.setAttribute('aria-label', 'Open the editor on the computer')
  gear.onclick = () => send('cp-editor')
  tabs.appendChild(gear)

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

function go(i: number): void {
  if (!config || !config.pages[i] || i === page) return
  page = i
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
  if (!digit && e.code !== 'Enter') return
  e.preventDefault()
  if (e.repeat) return
  if (digit) go(+digit[1] - 1)
  else muteDial()
})
document.addEventListener('contextmenu', (e) => e.preventDefault())
// Buttons must not keep the focus, or a dial press also presses the last button.
document.addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur())

DeskThing.on('cp-config' as any, ((d: any) => { config = d.payload; render() }) as any)
DeskThing.on('cp-state' as any, ((d: any) => {
  const local = levelOf(state.audio, dial)
  state = d.payload
  if (local && Date.now() < hold) { const l = levelOf(state.audio, dial); if (l) { l.volume = local.volume; l.muted = local.muted } }
  if (dial.startsWith('app:') && !levelOf(state.audio, dial)) dial = 'master'
  if (config && mixerSignature() !== mixerKey) render()
  else update()
}) as any)
DeskThing.on('cp-toast' as any, ((d: any) => toast(d.payload.text, d.payload.error)) as any)
DeskThing.on(DEVICE_CLIENT.MUSIC, ((d: any) => { if (d.payload) { song = d.payload; update() } }) as any)

const hello = (): void => send('cp-hello', { full: !config })
render()
hello()
const retry = window.setInterval(() => (config ? clearInterval(retry) : hello()), 1500)
setInterval(hello, 10000)
setInterval(update, 5000) // clock
window.focus()
