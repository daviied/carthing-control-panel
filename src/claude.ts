import { link } from '#link'
import { ClaudeState, ClaudeText } from '../shared/types'
import { iconSvg } from '../shared/icons'
import { showFrames } from './frames'

const send = (op: string, more: object = {}): void => link.send('cp-claude', { op, ...more })
let box: HTMLElement | null = null
let now: ClaudeState = { state: 'off', chats: [] }
export const claudeOpen = (): boolean => box !== null
const q = (s: string): HTMLElement => box!.querySelector(s) as HTMLElement

export function openClaude(id: string): void {
  if (box) remove()
  box = document.createElement('div')
  box.id = 'claude'
  box.innerHTML = `<canvas width="736" height="480"></canvas><div class="read"></div><div class="text"></div><div class="list"></div>
<div class="side"><div class="close" role="button" aria-label="Close Claude">${iconSvg('x')}</div><div class="all" role="button" aria-label="All chats">${iconSvg('message-circle')}</div><div class="reload" role="button" aria-label="Load the chat again">${iconSvg('refresh-cw')}</div><div class="look" role="button" aria-label="Change between text and picture"></div><div class="short" role="button"></div><div class="end" role="button" aria-label="Go to the end">${iconSvg('chevron-down')}</div></div>`
  document.body.appendChild(box)
  q('.close').onclick = closeClaude
  q('.all').onclick = () => send('list')
  q('.reload').onclick = () => send('reload')
  q('.look').onclick = () => send('picture', { on: !now.picture })
  q('.end').onclick = () => { if (now.picture) send('end'); else { const r = q('.read'); r.scrollTop = r.scrollHeight } }
  q('.short').onclick = () => { short = !short; try { localStorage.setItem('short', short ? '1' : '') } catch { /* not available */ } stay = true; shorten(); paint(); q('.read').scrollTop = 1e7 }
  const read = q('.read')
  read.onscroll = () => { stay = atEnd(); endKey(); older() }
  // New text must not pull the page away from a finger.
  for (const t of ['touchstart', 'pointerdown']) read.addEventListener(t, () => { finger = true })
  for (const t of ['touchend', 'touchcancel', 'pointerup']) read.addEventListener(t, () => { finger = false; stay = atEnd() })
  finger = false
  tries = 0
  have = 0
  stay = true
  // A finger moves the page. Collect the movement, because each message costs time.
  const c = q('canvas')
  let y = 0, moved = 0, timer = 0, down = false
  const flush = (): void => { timer = 0; if (moved) send('scroll', { y: Math.round(moved) }); moved = 0 }
  c.style.touchAction = 'none'
  c.addEventListener('pointerdown', (e) => { down = true; y = e.clientY })
  c.addEventListener('pointermove', (e) => {
    if (!down) return
    moved += (y - e.clientY) * 1.5
    y = e.clientY
    if (!timer) timer = window.setTimeout(flush, 60)
  })
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) c.addEventListener(t, () => { down = false })
  now = { state: 'loading', chats: [] }
  send('open', { id })
  paint()
}
function remove(): void { if (box) box.parentNode!.removeChild(box); box = null }
export function closeClaude(): void { if (box) { remove(); send('stop') } }

let have = 0 // blocks on the screen
let stay = true // follow the newest text
let finger = false
let short = false
try { short = !!localStorage.getItem('short') } catch { /* not available */ }
let asked = 0, tries = 0, before = ''
/** Near the start of the known text, ask for more. */
function older(): void {
  if (q('.read').scrollTop > 300 || Date.now() - asked < 2500 || now.picture || now.state !== 'on' || !have) return
  const first = q('.read').querySelector('.b')!.textContent!
  if (first === before) { if (++tries > 2) return } else tries = 0 // the start of the chat
  before = first
  asked = Date.now()
  send('older')
}
/** The short view has only the messages of the user, and the last text of Claude before the next one. */
function shorten(): void {
  const list = q('.read').querySelectorAll('.b')
  let done = false, open = false
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i].classList, user = c.contains('u')
    if (user) done = open = false
    else if (c.contains('t')) { if (open) done = true }
    else open = true
    c.toggle('less', short && !user && done)
  }
}
const atEnd = (): boolean => { const r = q('.read'); return r.scrollHeight - r.clientHeight - r.scrollTop < 40 }
const endKey = (): void => { q('.end').style.visibility = now.state === 'on' && !(now.picture ? now.follow : stay) ? '' : 'hidden' }
link.on('cp-claude-text', (t: ClaudeText) => {
  if (!box) return
  if (t.from > have) return send('keep', { fresh: true }) // a part is missing
  const r = q('.read'), text = r.querySelectorAll('.b'), below = r.scrollHeight - r.scrollTop, more = t.from === 0 && t.blocks.length > have && have > 0
  for (let i = text.length - 1; i >= t.from; i--) r.removeChild(text[i])
  const note = r.querySelector('.busy')
  if (note) r.removeChild(note)
  for (const [kind, s] of t.blocks) {
    const e = document.createElement('div')
    e.className = 'b ' + kind
    e.textContent = s
    r.appendChild(e)
  }
  have = t.from + t.blocks.length
  shorten()
  if (t.busy) {
    const e = document.createElement('div'), all = r.querySelectorAll('.b'), last = all[all.length - 1]
    e.className = 'busy'
    e.textContent = last && last.classList.contains('t') ? `Claude works: ${last.textContent!.split('\n')[0].slice(0, 80)}` : 'Claude works…'
    r.appendChild(e)
  }
  if (stay && !finger) r.scrollTop = r.scrollHeight
  // Older text comes in at the top. Keep the text that the user reads in its place.
  else if (more) r.scrollTop = r.scrollHeight - below
  endKey()
})

function paint(): void {
  if (!box) return
  box.className = now.state + (now.picture ? ' picture' : '')
  q('.text').textContent = now.state === 'loading' ? `Opening ${now.name || 'Claude'}…` : now.state === 'list' ? now.message || '' : ''
  endKey()
  q('.look').style.visibility = now.state === 'on' ? '' : 'hidden'
  q('.short').style.visibility = now.state === 'on' && !now.picture ? '' : 'hidden'
  q('.short').textContent = short ? 'All' : 'Short'
  q('.look').innerHTML = iconSvg(now.picture ? 'type' : 'image')
  q('.reload').style.visibility = now.state === 'on' ? '' : 'hidden'
  const list = q('.list')
  list.innerHTML = ''
  if (now.state === 'list') for (const c of now.chats) {
    const b = document.createElement('div')
    b.setAttribute('role', 'button')
    b.textContent = c.name
    b.onclick = () => send('open', { id: c.id })
    list.appendChild(b)
  }
}
link.on('cp-claude', (s: ClaudeState) => {
  if (!box) return
  if (s.state !== 'on') { q('.read').innerHTML = ''; have = 0; stay = true }
  now = s
  if (s.state === 'off') return remove()
  paint()
})
showFrames(() => (box && now.state === 'on' ? (q('canvas') as HTMLCanvasElement) : null), () => { if (box) send('ack') })
setInterval(() => { if (box) send('keep') }, 3000)
// At the top there are no more scroll events. Also, a chat with many tasks can have little text at first.
setInterval(() => { if (box && !finger) older() }, 1000)
link.onUp(() => { if (box) send('keep', { fresh: true }) })
