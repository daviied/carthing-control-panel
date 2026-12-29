import { createHash, randomBytes, randomInt } from 'node:crypto'
import { createSocket, Socket } from 'node:dgram'
import { createServer, Server } from 'node:https'
import { networkInterfaces } from 'node:os'
import { TLSSocket } from 'node:tls'
import { RawData, WebSocket, WebSocketServer } from 'ws'
import { RemoteStatus } from '../shared/types'
import { Identity } from './identity'

export const LINK_PORT = Number(process.env.CONTROL_PANEL_LINK_PORT) || 8898
const HELLO = 'carthing-control-panel?'
const REFUSED = 4001
/** Changes when the messages or the buttons change, so that two versions do not mix. */
const PROTOCOL = 2
const OTHER_VERSION = 4002

export interface RemoteSettings {
  allow: boolean
  guests: { id: string; name: string }[]
  hosts: { id: string; name: string; address: string }[]
  active: string | null
}
export const remoteDefaults = (): RemoteSettings => ({ allow: false, guests: [], hosts: [], active: null })

interface Options {
  name: string
  identity: Identity
  settings: RemoteSettings
  save: () => void
  /** A message from the Car Thing of a guest, for this computer */
  receive: (type: string, payload: unknown) => void
  /** A message from the host, for the Car Thing on this computer */
  toScreen: (type: string, payload: unknown) => void
  /** The Car Thing must read all data again */
  resetScreen: () => void
  onChange: () => void
  onPending: (name: string) => void
}

const hash = (...p: string[]): string => createHash('sha256').update(p.join('|')).digest('hex')
const clean = (s: unknown): string => String(s ?? '').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'Computer'
const peerId = (s: unknown): string => ((s as TLSSocket).getPeerCertificate?.()?.fingerprint256 || '').replace(/:/g, '').toLowerCase()
const parse = (d: RawData): any => { try { return JSON.parse(String(d)) || {} } catch { return {} } }
const say = (ws: WebSocket, type: string, payload: unknown): void => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, payload })) }

/** Both computers show this code. The nonces make it impossible to prepare a certificate that gives the same code. */
const pairCode = (host: string, guest: string, a: string, b: string): string => {
  const n = String(parseInt(hash(host, guest, a, b).slice(0, 12), 16) % 1e6).padStart(6, '0')
  return `${n.slice(0, 3)} ${n.slice(3)}`
}

const networks = (): { address: string; broadcast: string }[] => Object.entries(networkInterfaces())
  .filter(([n]) => !/^(docker|br-|veth|virbr|vEthernet|vmnet|VirtualBox|VMware)/i.test(n)).flatMap(([, l]) => l || [])
  .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => {
    const m = a.netmask.split('.').map(Number)
    return { address: a.address, broadcast: a.address.split('.').map((x, i) => (+x & m[i]) | (~m[i] & 255)).join('.') }
  })

/**
 * Connects two computers, so that the Car Thing on one (the guest) shows and controls the other (the host).
 * All data is in TLS 1.3 with a certificate on both sides. The host accepts only computers that its user approved.
 */
export class Remote {
  private s: RemoteSettings
  private server: Server | null = null
  private wss: WebSocketServer | null = null
  private udp: Socket | null = null
  private error = ''
  private live = new Map<WebSocket, string>() // connected guests
  private asking: { ws: WebSocket; id: string; name: string; code: string } | null = null
  private pairing: { ws: WebSocket; name: string; code: string; error: string } | null = null
  private pairError: RemoteStatus['pairing'] = null
  private host: WebSocket | null = null // open and checked
  private retry: NodeJS.Timeout | undefined
  private attempt = 0
  private failures = 0
  private problem = ''
  private found: { id: string; name: string; address: string }[] = []
  private ping = setInterval(() => this.broadcast('cp-ping', null), 5000)

  constructor(private o: Options) { this.s = o.settings }

  start(): void {
    if (this.s.allow) this.listen()
    this.connect()
  }
  stop(): void {
    clearInterval(this.ping)
    this.attempt++
    clearTimeout(this.retry)
    this.host?.terminate()
    this.pairing?.ws.terminate()
    this.close()
  }

  status(): RemoteStatus {
    const online = new Set(this.live.values())
    return {
      name: this.o.name, allow: this.s.allow, addresses: this.s.allow ? networks().map((n) => n.address) : [], error: this.error,
      pending: this.asking && this.asking.code ? { name: this.asking.name, code: this.asking.code } : null,
      guests: this.s.guests.map((g) => ({ ...g, online: online.has(g.id) })),
      hosts: this.s.hosts, active: this.s.active, online: !!this.host, found: this.found.filter((f) => !this.s.hosts.some((h) => h.id === f.id)),
      pairing: this.pairing ? { name: this.pairing.name, code: this.pairing.code, error: '' } : this.pairError
    }
  }

  // ---- this computer is the host

  private listen(): void {
    this.error = ''
    const { key, cert, id } = this.o.identity
    const server = createServer({ key, cert, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3' }, (_q, r) => { r.writeHead(404); r.end() })
    const wss = new WebSocketServer({ server, path: '/link', maxPayload: 1 << 16 })
    server.on('tlsClientError', () => {})
    const failed = (e: NodeJS.ErrnoException): void => {
      this.close()
      this.error = e.code === 'EADDRINUSE' ? `A different program uses port ${LINK_PORT}` : e.message
      this.o.onChange()
    }
    wss.on('error', failed) // also gets the errors of the server
    wss.on('connection', (ws, req) => {
      ws.on('error', () => {})
      const guest = peerId(req.socket)
      if (!guest) return ws.close(REFUSED)
      const known = this.s.guests.find((g) => g.id === guest)
      if (!known) return this.accept(ws, guest)
      if (!new RegExp(`[?&]v=${PROTOCOL}(&|$)`).test(req.url || '')) return ws.close(OTHER_VERSION)
      this.live.set(ws, guest)
      this.o.onChange()
      say(ws, 'welcome', { v: PROTOCOL })
      ws.on('message', (d) => { const m = parse(d); if (/^cp-/.test(m.type) && m.type !== 'cp-editor' && this.live.has(ws)) this.o.receive(m.type, m.payload) })
      ws.on('close', () => { this.live.delete(ws); this.o.onChange() })
    })
    server.listen(LINK_PORT)
    this.server = server
    this.wss = wss

    // Answers the search of other computers. It gives only the name and the certificate hash.
    const udp = createSocket({ type: 'udp4', reuseAddr: true })
    udp.on('error', () => udp.close())
    udp.on('message', (m, from) => { if (String(m) === HELLO) udp.send(JSON.stringify({ app: HELLO, id, name: this.o.name }), from.port, from.address, () => {}) })
    udp.bind(LINK_PORT)
    this.udp = udp
  }

  private close(): void {
    for (const c of this.wss?.clients || []) c.terminate()
    this.wss?.close()
    this.server?.close()
    this.server?.closeAllConnections()
    try { this.udp?.close() } catch { /* it is closed */ }
    this.server = this.wss = this.udp = null
    this.asking = null
  }

  /** An unknown computer. It gets nothing until the user approves it here. */
  private accept(ws: WebSocket, id: string): void {
    if (this.asking) return ws.close(REFUSED, 'busy')
    const ask = this.asking = { ws, id, name: '', code: '' }
    const nonce = randomBytes(16).toString('hex')
    let commit = ''
    const timer = setTimeout(() => ws.close(REFUSED, 'timeout'), 120000)
    const early = setTimeout(() => { if (!ask.code) ws.close(REFUSED) }, 10000)
    ws.on('message', (d) => {
      const m = parse(d)
      if (m.type === 'pair' && !commit) {
        commit = String(m.payload?.commit)
        ask.name = clean(m.payload?.name)
        say(ws, 'pair', { nonce, name: this.o.name })
      } else if (m.type === 'reveal' && commit && !ask.code) {
        const other = String(m.payload?.nonce)
        if (hash(other) !== commit) return ws.close(REFUSED)
        ask.code = pairCode(this.o.identity.id, id, other, nonce)
        this.o.onPending(ask.name)
        this.o.onChange()
      }
    })
    ws.on('close', () => { clearTimeout(timer); clearTimeout(early); if (this.asking === ask) { this.asking = null; this.o.onChange() } })
  }

  /** Sends data of this computer to all guests. */
  broadcast(type: string, payload: unknown): void {
    if (!this.live.size) return
    const data = JSON.stringify({ type, payload })
    for (const ws of this.live.keys()) if (ws.readyState === WebSocket.OPEN) ws.send(data)
  }

  // ---- this computer is the guest

  /** True if the Car Thing on this computer shows a different computer. */
  get away(): boolean { return !!this.s.active }
  send(type: string, payload: unknown): void { if (this.host) say(this.host, type, payload) }
  /** Text for the Car Thing while there is no connection to the host */
  get waiting(): string | null {
    const h = this.s.hosts.find((x) => x.id === this.s.active)
    return h && !this.host ? this.problem || `Waiting for ${h.name}` : null
  }

  private dial(address: string): WebSocket {
    const [ip, port] = address.split(':')
    const { key, cert } = this.o.identity
    // The certificate is self-signed. The code after "open" compares its hash, and sends nothing before that.
    return new WebSocket(`wss://${ip}:${port || LINK_PORT}/link?v=${PROTOCOL}`, { key, cert, rejectUnauthorized: false, minVersion: 'TLSv1.3', handshakeTimeout: 6000, maxPayload: 32 << 20, perMessageDeflate: false })
  }

  private connect(): void {
    const mine = ++this.attempt
    clearTimeout(this.retry)
    this.host?.terminate()
    this.host = null
    this.problem = ''
    const h = this.s.hosts.find((x) => x.id === this.s.active)
    if (!h) return
    const ws = this.dial(h.address)
    let peer = '', last = Date.now()
    ws.on('upgrade', (r) => { peer = peerId(r.socket) })
    ws.on('error', () => {})
    ws.on('message', (d) => {
      last = Date.now()
      if (mine !== this.attempt || peer !== h.id) return ws.terminate()
      const m = parse(d)
      if (m.type === 'welcome' && m.payload?.v !== PROTOCOL) return ws.close(OTHER_VERSION)
      if (m.type === 'welcome') {
        this.host = ws; this.failures = 0; this.problem = ''
        this.o.resetScreen(); this.o.onChange()
      } else if (this.host === ws && /^cp-/.test(m.type) && m.type !== 'cp-ping') this.o.toScreen(m.type, m.payload)
    })
    const watch = setInterval(() => { if (Date.now() - last > 15000) ws.terminate() }, 3000)
    ws.on('close', (code) => {
      clearInterval(watch)
      if (mine !== this.attempt) return
      if (this.host === ws) this.host = null
      if (code === REFUSED) this.problem = `${h.name} does not accept this computer. Connect it again in the editor.`
      if (code === OTHER_VERSION) this.problem = `Install the same version of the app on ${h.name} and on this computer.`
      this.o.toScreen('cp-link', this.waiting)
      this.o.onChange()
      // The address of the host can change, so search for it also.
      if (++this.failures % 3 === 0) void this.find().then((l) => {
        const now = l.find((x) => x.id === h.id)
        if (now && now.address !== h.address && !h.address.includes(':')) { h.address = now.address; this.o.save() }
      })
      this.retry = setTimeout(() => this.connect(), Math.min(10000, 1000 * this.failures + randomInt(500)))
    })
  }

  private find(): Promise<typeof this.found> {
    return new Promise((resolve) => {
      const list: typeof this.found = []
      const udp = createSocket('udp4')
      udp.on('error', () => {})
      udp.on('message', (d, from) => {
        const m = parse(d)
        if (m.app !== HELLO || !/^[0-9a-f]{64}$/.test(m.id) || m.id === this.o.identity.id || list.length > 20) return
        if (!list.some((x) => x.id === m.id)) list.push({ id: m.id, name: clean(m.name), address: from.address })
      })
      udp.bind(0, () => {
        try { udp.setBroadcast(true) } catch { /* search only by address */ }
        for (const b of new Set(['255.255.255.255', ...networks().map((n) => n.broadcast)])) udp.send(HELLO, LINK_PORT, b, () => {})
      })
      setTimeout(() => { udp.close(); resolve(list) }, 1500)
    })
  }

  private pair(address: string): void {
    this.pairing?.ws.terminate()
    this.pairError = null
    const ws = this.dial(address)
    const nonce = randomBytes(16).toString('hex')
    const p = this.pairing = { ws, name: address, code: '', error: '' }
    let id = '', open = false
    ws.on('upgrade', (r) => { id = peerId(r.socket) })
    ws.on('error', () => {})
    ws.on('open', () => { open = true; say(ws, 'pair', { name: this.o.name, commit: hash(nonce) }) })
    ws.on('message', (d) => {
      const m = parse(d)
      if (id === this.o.identity.id) { this.pairing = null; this.pairError = { name: address, code: '', error: 'This is the address of this computer. Use the address of the other computer.' }; ws.close(); return this.o.onChange() }
      if (m.type === 'pair' && !p.code) {
        p.name = clean(m.payload?.name)
        p.code = pairCode(id, this.o.identity.id, nonce, String(m.payload?.nonce))
        say(ws, 'reveal', { nonce })
        this.o.onChange()
      } else if ((m.type === 'paired' && p.code) || m.type === 'welcome') {
        // "welcome": the host knows this computer from before.
        this.pairing = null
        const old = this.s.hosts.find((h) => h.id === id)
        this.s.hosts = [...this.s.hosts.filter((h) => h.id !== id), { id, name: p.code ? p.name : old?.name || clean(m.payload?.name || address), address }]
        ws.close()
        this.use(id)
      }
    })
    ws.on('close', (_c, reason) => {
      if (this.pairing !== p) return
      this.pairing = null
      this.pairError = { name: p.name, code: '', error: !open ? `Cannot connect to ${address}. Check the address, that the other computer allows connections, and its firewall.`
        : String(reason) === 'busy' ? 'The other computer has an open request. Answer it there first.' : 'The other computer did not approve the connection.' }
      this.o.onChange()
    })
  }

  private use(id: string | null): void {
    this.s.active = this.s.hosts.some((h) => h.id === id) ? id : null
    this.failures = 0
    this.o.save()
    this.connect()
    this.o.resetScreen()
    this.o.onChange()
  }

  /** Commands from the editor */
  async command(c: any): Promise<void> {
    const id = String(c?.id ?? '')
    switch (c?.op) {
      case 'allow':
        this.s.allow = !!c.on
        this.o.save()
        this.close()
        if (this.s.allow) this.listen(); else this.error = ''
        break
      case 'answer': {
        const a = this.asking
        // The code must be the one that the user saw.
        if (!a || !a.code || a.code !== c.code) throw new Error('This request is not open now')
        this.asking = null
        if (c.ok) {
          this.s.guests = [...this.s.guests.filter((g) => g.id !== a.id), { id: a.id, name: a.name }]
          this.o.save()
          say(a.ws, 'paired', null)
          a.ws.close()
        } else a.ws.close(REFUSED)
        break
      }
      case 'remove-guest':
        this.s.guests = this.s.guests.filter((g) => g.id !== id)
        this.o.save()
        for (const [ws, g] of this.live) if (g === id) { this.live.delete(ws); ws.close(REFUSED) }
        break
      case 'find': this.found = await this.find(); break
      case 'pair': {
        const address = String(c.address || '').trim()
        if (!/^[\w.-]+(:\d+)?$/.test(address)) throw new Error('The address is not valid. Example: 192.168.1.20')
        this.pair(address)
        break
      }
      case 'cancel': { const p = this.pairing; this.pairing = null; this.pairError = null; p?.ws.terminate(); break }
      case 'use': this.use(id || null); break
      case 'remove-host':
        this.s.hosts = this.s.hosts.filter((h) => h.id !== id)
        this.use(this.s.active === id ? null : this.s.active)
        break
    }
    this.o.onChange()
  }
}
