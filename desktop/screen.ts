import { IncomingMessage, Server } from 'node:http'
import { Duplex } from 'node:stream'
import { timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

/** The WebSocket for the Car Thing. The token stops other web pages and programs on this computer. */
export class Screen {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 16 })
  private ping = setInterval(() => this.send('cp-ping', null), 5000)
  constructor(private token: string, private receive: (type: string, payload: unknown) => void, private greet: () => void) {}

  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url || '/', 'http://localhost')
      const given = Buffer.from(url.searchParams.get('token') || ''), want = Buffer.from(this.token)
      if (url.pathname === '/browser') return // see browser.ts
      if (url.pathname !== '/screen' || given.length !== want.length || !timingSafeEqual(given, want)) return socket.destroy()
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('error', () => {})
        this.greet()
        ws.on('message', (data) => {
          try {
            const m = JSON.parse(String(data))
            if (typeof m.type === 'string') this.receive(m.type, m.payload)
          } catch { /* not a message from the panel */ }
        })
      })
    })
  }
  send(type: string, payload: unknown): void {
    if (!this.wss.clients.size) return
    const data = JSON.stringify({ type, payload })
    for (const c of this.wss.clients) if (c.readyState === WebSocket.OPEN) c.send(data)
  }
  /** One picture of a video. A slow connection loses pictures, and does not get late. */
  frame(jpeg: Buffer): void { for (const c of this.wss.clients) if (c.readyState === WebSocket.OPEN && c.bufferedAmount < 400000) c.send(jpeg, { binary: true }) }
  /** The page connects again and reads all data. */
  reset(): void { for (const c of this.wss.clients) c.terminate() }
  close(): void { clearInterval(this.ping); for (const c of this.wss.clients) c.terminate() }
}
