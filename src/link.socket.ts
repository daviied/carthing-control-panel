import { Link } from './link'

// The desktop app writes these values into the page before it copies the page to the Car Thing.
const { port, token } = (window as any).CONTROL_PANEL as { port: number; token: string }
const listeners: Record<string, ((p: any) => void)[]> = {}
const frames: ((b: Blob) => void)[] = []
const up: (() => void)[] = []
const down: ((d: boolean) => void)[] = []
let ws: WebSocket | null = null
let last = 0

function connect(): void {
  const s = new WebSocket(`ws://localhost:${port}/screen?token=${token}`)
  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    if (ws === s) ws = null
    down.forEach((f) => f(true))
    setTimeout(connect, 1000)
  }
  last = Date.now()
  s.onopen = () => { ws = s; last = Date.now(); down.forEach((f) => f(false)); up.forEach((f) => f()) }
  s.onmessage = (e) => {
    last = Date.now()
    if (typeof e.data !== 'string') return frames.forEach((f) => f(e.data))
    const m = JSON.parse(e.data)
    ;(listeners[m.type] || []).forEach((f) => f(m.payload))
  }
  s.onclose = s.onerror = () => { s.close(); end() }
  // USB can stop without a message. The server sends data at least each 5 seconds.
  const watch = setInterval(() => {
    if (ended) return clearInterval(watch)
    if (Date.now() - last > 15000) { s.close(); end() }
  }, 3000)
}
setTimeout(connect, 0)

export const link: Link = {
  standalone: true,
  send: (type, payload = {}) => { if (ws) ws.send(JSON.stringify({ type, payload })) },
  on: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn) },
  onFrame: (fn) => { frames.push(fn) },
  onUp: (fn) => { up.push(fn) },
  onDown: (fn) => { down.push(fn) }
}
