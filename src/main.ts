import { link } from '#link'
import { COLORS, Config, EMPTY_STATE, levelOf, PanelState, ScreenAction, SLOTS, Song, Target, targetName, Tile } from '../shared/types'
import { view } from '../shared/vars'
import { iconSvg } from '../shared/icons'
import { projectTiles, qosTiles } from '../shared/projects'
import { buildOpen, closeBuild, openBuild } from './build'
import { buildCameras, forgetPresets, onCameras } from './cameras'
import { claudeOpen, closeClaude, openClaude } from './claude'
import { closeVideo, openVideo, videoOpen, videoTick, videoToggle } from './video'
import './style.css'

const send = link.send
const me = Math.random().toString(36).slice(2) // the name of this screen
const HOLD = 500

let config: Config | null = null
let state: PanelState = EMPTY_STATE
let song: Song | null = null
let songAt = 0 // when the position was correct
let art = ''
let showMusic = false
let camera: string | null = null // the open camera, "" for all, or null
let page = 0
let dial: Target = 'master' // different only on a mixer page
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

const setText = (e: HTMLElement, t: string): void => { if (e.textContent !== t) e.textContent = t }

function selectDial(t: Target): void {
  dial = dial === t && t !== 'master' ? 'master' : t
  update()
}

function buildTile(t: Tile, mixer: boolean): HTMLElement {
  const b = el('div', 'tile') // Chrome 69 does not lay out flex in a <button>
  b.setAttribute('role', 'button')
  b.style.setProperty('--c', t.color)
  b.style.gridColumn = String((t.slot % 4) + 1)
  b.style.gridRow = String(Math.floor(t.slot / 4) + 1)
  const top = el('div', 'top'), icon = el('div', 'icon'), value = el('div', 'value'), label = el('div', 'label'), bar = el('div', 'bar')
  top.appendChild(icon)
  top.appendChild(value)
  const NS = 'http://www.w3.org/2000/svg', graph = document.createElementNS(NS, 'svg'), points = document.createElementNS(NS, 'polyline')
  graph.setAttribute('class', 'graph')
  graph.setAttribute('viewBox', '0 0 100 100')
  graph.setAttribute('preserveAspectRatio', 'none')
  graph.appendChild(points)
  b.appendChild(graph)
  b.appendChild(top)
  b.appendChild(label)
  b.appendChild(bar)
  if (t.big) b.classList.add('big')
  let cover: HTMLImageElement | null = null
  if (t.show === 'song') {
    b.classList.add('song')
    cover = el('img', 'art') as HTMLImageElement
    cover.onerror = () => { cover!.style.display = 'none' }
    b.insertBefore(cover, top)
  }
  const dialTarget = t.steps.reduce((l, s) => l.concat(s), [] as Tile['steps'][0]).map((a) => (a.type === 'dial' ? a.target : '')).filter(Boolean)[0]
  let shownIcon = ''
  updaters.push(() => {
    const v = view(t, { state, song })
    const ask = asking === t.id
    const key = v.image || v.icon
    if (key !== shownIcon) {
      shownIcon = key
      icon.className = v.image ? 'icon image' : 'icon'
      icon.innerHTML = v.image || v.icon === 'none' ? '' : iconSvg(v.icon)
      if (v.image) { const img = el('img') as HTMLImageElement; img.src = v.image; icon.appendChild(img) }
      icon.style.display = key === 'none' ? 'none' : ''
    }
    b.style.setProperty('--c', v.color)
    setText(label, ask ? 'Tap again' : v.label)
    setText(value, v.value || '')
    value.className = 'value' + ((v.value || '').length > 6 || /[a-z]{5}/i.test(v.value || '') ? ' small' : '')
    if (points.getAttribute('points') !== (v.chart || '')) points.setAttribute('points', v.chart || '')
    bar.style.display = v.bar === null ? 'none' : ''
    bar.style.transform = `scaleX(${v.bar || 0})`
    b.classList.toggle('plain', key === 'none' && v.value === null)
    b.classList.toggle('lines', key === 'none' || v.label.indexOf('\n') >= 0)
    b.classList.toggle('active', v.fill)
    b.classList.toggle('off', v.off)
    b.classList.toggle('ask', ask)
    b.classList.toggle('target', mixer && dial === dialTarget)
    if (cover) {
      const src = song ? art : ''
      if (cover.getAttribute('src') !== src) { cover.setAttribute('src', src); cover.style.display = src ? '' : 'none' }
    }
  })

  const hit = (): void => { b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 150) }
  let timer = 0, held = false
  if (t.hold.length) {
    b.addEventListener('pointerdown', () => {
      held = false
      clearTimeout(timer)
      timer = window.setTimeout(() => { held = true; hit(); send('cp-press', { id: t.id, hold: true, from: me }) }, HOLD)
    })
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(type, () => clearTimeout(timer))
  }
  b.onclick = () => {
    if (held) { held = false; return }
    if (mixer) return selectDial(dialTarget)
    if (!t.steps.some((s) => s.length > 0)) return
    if (t.confirm && asking !== t.id) {
      asking = t.id
      clearTimeout(timers.ask)
      timers.ask = window.setTimeout(() => { asking = null; update() }, 3000)
      return update()
    }
    asking = null
    hit()
    send('cp-press', { id: t.id, from: me })
    update()
  }
  return b
}

function mixerTiles(): Tile[] {
  const t = (target: Target, icon: string, color: string, slot: number): Tile =>
    ({ id: target, slot, label: targetName(target), icon, color, show: target === 'master' ? 'volume' : target === 'mic' ? 'mic_volume' : 'volume:' + target.slice(4), steps: [[{ type: 'dial', target }]], hold: [], rules: [] })
  const list = [t('master', 'volume-2', COLORS[2], 0)]
  if (state.audio.mic) list.push(t('mic', 'mic', COLORS[1], 1))
  for (const a of state.audio.apps) list.push(t('app:' + a.name, 'app-window', COLORS[4 + (list.length % 4)], list.length))
  return list.slice(0, SLOTS)
}
// These pages change their buttons without a change of the configuration.
const mixerSignature = (): string => {
  const kind = !showMusic && camera === null ? config!.pages[page].kind : ''
  return kind === 'mixer' || kind === 'projects' || kind === 'qos' ? kind + (kind === 'mixer' ? mixerTiles() : kind === 'qos' ? qosTiles(state.qos || []) : projectTiles(state.projects || [])).map((t) => t.id + (kind === 'qos' ? t.label : '')).join('|') : ''
}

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

/** The pages with one top button, as positions in the list */
const single = (): number[] => config!.pages.map((_, i) => i).filter((i) => !config!.pages[i].keys)

function render(): void {
  updaters = []
  const grid = $('grid'), tabs = $('tabs')
  grid.innerHTML = ''
  tabs.innerHTML = ''
  if (!config) { message('Connecting to your computer…'); return update() }
  page = Math.min(page, config.pages.length - 1)
  // Always four places, so each tab stays below its preset button.
  const keys = single(), pair = config.pages[page].keys || ''
  for (let n = 0; n < 4; n++) {
    const i = keys[n] ?? -1
    const b = el('button', (i === page || pair.includes(String(n + 1))) && !showMusic && camera === null ? 'on' : '') as HTMLButtonElement
    b.textContent = i < 0 ? '' : config.pages[i].name
    b.disabled = i < 0
    b.onclick = () => go(i)
    tabs.appendChild(b)
  }
  // DeskThing keeps the fifth button, thus the corner opens the editor there. The desktop app uses it for music.
  const corner = el('button', 'gear' + (showMusic ? ' on' : ''), iconSvg(link.standalone ? 'music' : 'settings'))
  corner.setAttribute('aria-label', link.standalone ? 'Music' : 'Open the editor on the computer')
  corner.onclick = () => (link.standalone ? setMusic(!showMusic) : send('cp-editor'))
  tabs.appendChild(corner)

  if (showMusic) { buildMusic(grid); return update() }
  if (camera !== null) { buildCameras(grid, camera, openCamera, closeCamera); return update() }
  const p = config.pages[page]
  if (p.kind !== 'mixer') dial = 'master'
  mixerKey = mixerSignature()
  if (p.kind === 'cameras') { buildCameras(grid, '', openCamera, null); return update() }
  const tiles = p.kind === 'mixer' ? mixerTiles() : p.kind === 'projects' ? projectTiles(state.projects || []) : p.kind === 'qos' ? qosTiles(state.qos || []) : p.tiles
  tiles.forEach((t) => grid.appendChild(buildTile(t, p.kind === 'mixer')))
  if (!tiles.length && p.kind === 'projects') message('No projects now. Work with Claude Code or push to GitHub, and the buttons show here.')
  else if (!tiles.length && p.kind === 'qos') message('No QoS policies. Make one in UniFi Network, and connect the UniFi console in the editor.')
  else if (!tiles.length) message('This page has no buttons.', 'Open the editor on your computer')
  update()
}

function update(): void {
  videoTick()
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
  camera = null
  dial = 'master'
  render()
}

let cameraFrom: string[] = [] // the views that the back button opens
function openCamera(id: string): void {
  if (!config || camera === id) return
  if (camera !== null) cameraFrom.push(camera)
  else cameraFrom = []
  camera = id
  showMusic = false
  dial = 'master'
  forgetPresets()
  render()
}
function closeCamera(): void {
  const last = cameraFrom.pop()
  camera = last === undefined ? null : last
  forgetPresets()
  render()
}

const clock = (s: number): string => `${Math.floor(s / 60)}:${('0' + Math.floor(s % 60)).slice(-2)}`
const position = (): number => {
  if (!song || song.position === null) return 0
  const p = song.position + (song.playing ? (Date.now() - songAt) / 1000 : 0)
  return song.duration ? Math.min(p, song.duration) : p
}
function buildMusic(grid: HTMLElement): void {
  const m = el('div', 'music', `<div><div class="cover"><img><div class="none">${iconSvg('music')}</div></div><div class="watch" role="button">${iconSvg('tv')}<span>Watch here</span></div></div>
<div class="info"><div class="title"></div><div class="artist"></div><div class="album"></div>
<div class="seek"><div class="line"><div></div></div></div><div class="times"><span></span><span></span></div>
<div class="keys"><div role="button" aria-label="Previous">${iconSvg('skip-back')}</div><div role="button" class="play" aria-label="Play or pause"></div><div role="button" aria-label="Next">${iconSvg('skip-forward')}</div></div></div>`)
  grid.appendChild(m)
  const q = (s: string): HTMLElement => m.querySelector(s) as HTMLElement
  const keys = m.querySelectorAll('.keys > div')
  const watch = q('.watch')
  if (link.standalone) watch.onclick = () => openVideo({ song: () => song, position, toggle, seek })
  else watch.style.display = 'none'
  const media = (cmd: string): void => send('cp-media', { cmd })
  const toggle = (): void => {
    if (song) { song.position = Math.round(position()); songAt = Date.now(); song.playing = !song.playing }
    media('playpause')
    update()
  }
  const seek = (seconds: number): void => {
    if (!song) return
    song.position = seconds
    songAt = Date.now()
    send('cp-seek', { seconds })
    update()
  }
  ;(keys[0] as HTMLElement).onclick = () => media('prev')
  ;(keys[1] as HTMLElement).onclick = toggle
  ;(keys[2] as HTMLElement).onclick = () => media('next')
  q('.seek').onclick = (e) => {
    if (!song || !song.duration) return
    const r = q('.line').getBoundingClientRect()
    seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * song.duration)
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
  if (!config || !config.pages[i] || (i === page && !showMusic && camera === null)) return
  page = i
  showMusic = false
  camera = null
  dial = 'master'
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
// Two top buttons together open a page also. The first button waits a moment if it can be part of a pair.
const held: Record<string, number> = {}
let waits: { key: string; timer: number } | null = null
function goKey(key: string): void { const i = config ? single()[+key - 1] : undefined; if (i !== undefined) go(i) }
function endWait(): void { if (!waits) return; clearTimeout(waits.timer); const { key } = waits; waits = null; goKey(key) }
function topKey(key: string): void {
  if (!config) return
  const pages = config.pages
  for (const other in held) {
    const pair = [key, other].sort().join(''), i = pages.map((p) => p.keys).indexOf(pair)
    if (other === key || i < 0 || Date.now() - held[other] > 5000) continue
    if (waits) clearTimeout(waits.timer)
    waits = null
    go(i)
    toast(pages[i].name, false)
    return
  }
  held[key] = Date.now()
  endWait()
  if (pages.some((p) => !!p.keys && p.keys.includes(key))) waits = { key, timer: window.setTimeout(endWait, 180) }
  else goKey(key)
}
document.addEventListener('keyup', (e) => {
  const digit = /^Digit([1-4])$/.exec(e.code)
  if (!digit) return
  delete held[digit[1]]
  if (waits && waits.key === digit[1]) endWait()
})
document.addEventListener('keydown', (e) => {
  const digit = /^Digit([1-4])$/.exec(e.code)
  const own = digit || e.code === 'Enter' || (link.standalone && (e.code === 'KeyM' || e.code === 'Escape'))
  if (!own) return
  e.preventDefault()
  if (e.repeat) return
  if (buildOpen() && e.code !== 'Enter') { closeBuild(); if (!digit) return }
  if (claudeOpen() && e.code !== 'Enter') { closeClaude(); if (!digit) return }
  if (videoOpen() && e.code !== 'Enter') { closeVideo(); if (!digit) return }
  if (digit) topKey(digit[1])
  else if (e.code === 'KeyM') setMusic(!showMusic)
  else if (e.code === 'Escape') { if (camera !== null) closeCamera(); else if (showMusic) setMusic(false); else goKey('1') }
  else if (videoToggle()) { /* the tab gets it */ }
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
link.on('cp-do', ({ action: a, to }: ScreenAction) => {
  if (!config || (to && to !== me)) return
  if (a.type === 'music') { if (link.standalone) setMusic(true) }
  else if (a.type === 'claude') { if (link.standalone) { closeVideo(); openClaude(a.chat) } }
  else if (a.type === 'build') { closeVideo(); closeClaude(); openBuild(a.repo) }
  else if (a.type === 'camera') openCamera(a.camera)
  else if (a.type === 'dial') {
    const i = config.pages.map((p) => p.kind).indexOf('mixer')
    if (i < 0) return toast('Add a mixer page in the editor first', true)
    go(i)
    if (levelOf(state.audio, a.target)) { dial = a.target; update() }
    else toast(`${targetName(a.target)} does not play audio`, true)
  }
  else {
    const n = config.pages.length, i = a.page === 'next' ? (page + 1) % n : a.page === 'prev' ? (page + n - 1) % n : config.pages.map((p) => p.id).indexOf(a.page)
    if (i < 0) toast('This page does not exist now', true)
    else go(i)
  }
})
onCameras(() => { if (config && (camera !== null || (!showMusic && config.pages[page].kind === 'cameras'))) render() })
window.addEventListener('cp-note', (e) => toast((e as CustomEvent).detail, true))
link.on('cp-toast', (d) => toast(d.text, d.error))
link.on('cp-song', (d) => { song = d; songAt = Date.now(); update() })
link.on('cp-art', (d) => { art = d || ''; update() })
link.on('cp-link', (text) => {
  const box = $('wait')
  box.textContent = text || ''
  box.style.display = text ? 'flex' : 'none'
})
link.onDown((down) => $('app').classList.toggle('down', down))
setInterval(() => { if (config) update() }, 500) // clock and song position

const hello = (): void => send('cp-hello', { full: !config })
link.onUp(() => send('cp-hello', { full: true }))
render()
hello()
const retry = window.setInterval(() => (config ? clearInterval(retry) : hello()), 1500)
setInterval(hello, 10000)
setInterval(update, 5000) // clock
window.focus()
