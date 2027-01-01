import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { IncomingMessage, Server } from 'node:http'
import { join } from 'node:path'
import { WebSocket, WebSocketServer } from 'ws'
import { BrowserStatus } from '../shared/types'

// The "key" in extension/manifest.json gives this id. Web pages cannot use this origin.
const ORIGIN = 'chrome-extension://eilgkghodeajhahgeobkenllfkmilfbn'
const FILES = ['manifest.json', 'background.js', 'page.js', 'icon.png']

export interface TabVideo { id: string; name: string; image: string; playing: boolean; audible: boolean; size: number }
interface Options { from: string; to: string; version: string; onFrame: (jpeg: Buffer) => void; onMessage: (m: any) => void; onChange: () => void; watch: () => boolean; onVisit: (url: string, title: string) => void }

/** The browser extension. It reads a video directly from a tab, so the tab can be behind other tabs. */
export class Browser {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 8 << 20 })
  private clients = new Map<number, WebSocket>()
  private next = 1
  private active = 0
  private asked = new Map<number, (v: any[]) => void>()
  private reloaded = false
  private ping = setInterval(() => { for (const c of this.clients.values()) c.send(this.hello()) }, 20000)
  /** "watch" = tell the app which Claude chat or GitHub repository is in front */
  private hello(): string { return JSON.stringify({ op: 'ping', watch: this.o.watch() }) }

  constructor(private o: Options) { if (existsSync(join(o.to, 'manifest.json'))) try { if (this.installed() !== o.version) this.copy() } catch (e) { console.warn('Extension:', (e as Error).message) } }

  get online(): boolean { return this.clients.size > 0 }
  status(): BrowserStatus { return { online: this.online, folder: existsSync(join(this.o.to, 'manifest.json')) ? this.o.to : '' } }
  private installed(): string { try { return JSON.parse(readFileSync(join(this.o.to, 'manifest.json'), 'utf8')).version } catch { return '' } }
  /** The browser loads the extension from a normal folder. */
  copy(): string {
    mkdirSync(this.o.to, { recursive: true })
    for (const f of FILES) writeFileSync(join(this.o.to, f), readFileSync(join(this.o.from, f)))
    return this.o.to
  }

  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost')
      if (url.pathname !== '/browser') return
      if (req.headers.origin !== ORIGIN) return void socket.destroy()
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const n = this.next++
        this.clients.set(n, ws)
        ws.on('error', () => {})
        ws.on('close', () => { this.clients.delete(n); if (this.active === n) { this.active = 0; this.o.onMessage({ op: 'end' }) } this.o.onChange() })
        ws.on('message', (d, binary) => {
          if (binary) { if (this.active === n) this.o.onFrame(d as Buffer); return }
          let m: any
          try { m = JSON.parse(String(d)) } catch { return }
          if (m?.op === 'found') this.asked.get(n)?.((Array.isArray(m.videos) ? m.videos : []).map((v: any) => ({ ...v, id: `tab:${n}:${v.id}` })))
          else if (m?.op === 'visit') { if (this.o.watch()) this.o.onVisit(String(m.url), String(m.title)) }
          else if (this.active === n) this.o.onMessage(m)
        })
        ws.send(this.hello())
        // After an app update the browser must read the new files. Only one time, or a second copy of the files gives a loop.
        if (url.searchParams.get('v') !== this.o.version && this.installed() === this.o.version && !this.reloaded) { this.reloaded = true; ws.send('{"op":"reload"}') }
        this.o.onChange()
      })
    })
  }

  async find(): Promise<TabVideo[]> {
    const all = await Promise.all([...this.clients].map(([n, ws]) => new Promise<any[]>((done) => {
      const t = setTimeout(() => end([]), 3000), end = (v: any[]): void => { clearTimeout(t); this.asked.delete(n); done(v) }
      this.asked.set(n, end)
      ws.send('{"op":"find"}')
    })))
    return all.flat().filter((v) => typeof v.name === 'string').map((v) => ({
      id: String(v.id), name: v.name.slice(0, 100), image: /^data:image\/jpeg;base64,[\w+/=]+$/.test(v.image) ? v.image : '', playing: !!v.playing, audible: !!v.audible, size: Number(v.size) || 0
    })).sort((a, b) => rate(b) - rate(a) || b.size - a.size)
  }
  use(id: string, fps: number): void {
    const [, n, ...rest] = id.split(':')
    this.stop()
    this.active = Number(n)
    this.send({ op: 'use', id: rest.join(':'), rate: fps })
  }
  send(m: object): void { const c = this.clients.get(this.active); if (c?.readyState === WebSocket.OPEN) c.send(JSON.stringify(m)) }
  stop(): void { this.send({ op: 'stop' }); this.active = 0 }
  dispose(): void { clearInterval(this.ping); for (const c of this.clients.values()) c.terminate() }
}
const rate = (v: TabVideo): number => (v.playing ? 2 : 0) + (v.audible ? 1 : 0)
