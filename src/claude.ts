import { link } from '#link'
import { ClaudeState } from '../shared/types'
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
  box.innerHTML = `<canvas width="736" height="480"></canvas><div class="text"></div><div class="list"></div>
<div class="side"><div class="close" role="button" aria-label="Close Claude">${iconSvg('x')}</div><div class="all" role="button" aria-label="All chats">${iconSvg('message-circle')}</div><div class="reload" role="button" aria-label="Load the chat again">${iconSvg('refresh-cw')}</div><div class="end" role="button" aria-label="Go to the end">${iconSvg('chevron-down')}</div></div>`
  document.body.appendChild(box)
  q('.close').onclick = closeClaude
  q('.all').onclick = () => send('list')
  q('.reload').onclick = () => send('reload')
  q('.end').onclick = () => send('end')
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

function paint(): void {
  if (!box) return
  box.className = now.state
  q('.text').textContent = now.state === 'loading' ? `Opening ${now.name || 'Claude'}…` : now.state === 'list' ? now.message || '' : ''
  q('.end').style.visibility = now.state === 'on' && !now.follow ? '' : 'hidden'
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
  now = s
  if (s.state === 'off') return remove()
  paint()
})
showFrames(() => (box && now.state === 'on' ? (q('canvas') as HTMLCanvasElement) : null), () => { if (box) send('ack') })
setInterval(() => { if (box) send('keep') }, 3000)
link.onUp(() => { if (box) send('keep', { fresh: true }) })
