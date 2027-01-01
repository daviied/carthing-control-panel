import { Agent, request } from 'node:https'
import { connect, TLSSocket } from 'node:tls'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Camera, CameraPreset, ProtectStatus } from '../shared/types'

const API = '/proxy/protect/api'
const HOST = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?$/i

interface Saved { host: string; user: string; password: string; cert: string; flipX: boolean; flipY: boolean; noCameras?: boolean }
interface Range { steps?: { min?: number; max?: number }; degrees?: { min?: number; max?: number }; ratio?: number }
interface Known extends Camera { pan?: Range; tilt?: Range; zoom?: Range; zoomNow: number }
interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }

interface Motor { x: number; y: number; z: number; start: number; guard?: NodeJS.Timeout; running: boolean; zoomed: boolean }

/** Stops new sign-ins, because UniFi locks a user after many wrong ones. */
class SignInError extends Error {}

const width = (r?: { min?: number; max?: number }): number => (typeof r?.min === 'number' && typeof r?.max === 'number' && r.max > r.min ? r.max - r.min : 0)

/**
 * Cameras of a UniFi Protect console in the local network. It uses the same interface as the Protect web page,
 * because the official API has no pan, tilt, and zoom. Ubiquiti does not document it, so it can change.
 */
export class Protect {
  private s: Saved | null = null
  private agent: Agent | null = null
  private cookie = ''
  private csrf = ''
  private signIn: Promise<void> | null = null
  private list = new Map<string, Known>()
  private state: ProtectStatus['state'] = 'off'
  private message = ''
  private blocked = false // the user must correct the connection first
  private lastRead = 0
  private reading: Promise<void> | null = null
  private motors = new Map<string, Motor>()
  private pictures = new Map<string, Promise<string>>()
  /** UniFi Network on the same console */
  other: { works: () => Promise<boolean>; reset: () => void } | null = null

  /** The password is not in config.json, because users export and share that file. */
  constructor(private file: string, private onChange: () => void) {
    try {
      const s = JSON.parse(readFileSync(file, 'utf8'))
      if (s?.host && s.user && s.password && s.cert) { this.s = s; this.state = s.noCameras ? 'ready' : 'connecting'; this.open() }
    } catch { /* not set up */ }
  }

  status(): ProtectStatus {
    return { state: this.state, message: this.message, host: this.s?.host || '', user: this.s?.user || '', flipX: !!this.s?.flipX, flipY: !!this.s?.flipY, cameras: this.cameras() }
  }
  cameras(): Camera[] { return [...this.list.values()].map(({ id, name, online, ptz }) => ({ id, name, online, ptz })) }

  async command(c: any): Promise<ProtectStatus> {
    if (c?.op === 'remove') {
      rmSync(this.file, { force: true })
      this.close(); this.s = null; this.list.clear(); this.state = 'off'; this.message = ''; this.blocked = false
      this.other?.reset()
      this.onChange()
    } else if (c?.op === 'flip' && this.s) {
      this.s.flipX = !!c.x; this.s.flipY = !!c.y
      this.save()
    } else if (c?.op === 'connect') await this.setup(c)
    return this.status()
  }

  private async setup(c: any): Promise<void> {
    const host = String(c.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, ''), user = String(c.user || '').trim()
    if (!HOST.test(host)) throw new Error('This is not an address. Example: 192.168.1.1')
    // The saved password goes only to the console that it is for.
    const password = String(c.password || '') || (this.s?.host === host && this.s.user === user ? this.s.password : '')
    if (!user || !password) throw new Error('Type the user name and the password')
    this.close()
    if (this.reading) await this.reading
    this.s = { host, user, password, cert: '', flipX: !!this.s?.flipX, flipY: !!this.s?.flipY }
    this.list.clear(); this.blocked = false; this.state = 'connecting'; this.message = ''
    this.open()
    this.other?.reset()
    await this.read()
    // A console without Protect, or a user without access to it, can still control the network.
    if (this.status().state !== 'ready' && !this.blocked && await this.other?.works()) { this.s.noCameras = true; this.state = 'ready'; this.message = ''; this.onChange() }
    if (this.status().state === 'ready') this.save()
  }
  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.s, null, 2), { mode: 0o600 })
  }

  /** Consoles have a self-signed certificate. The app keeps its hash at setup, and sends nothing to a console with a different one. */
  private open(): void {
    const s = this.s!
    this.agent = new Agent({ keepAlive: true, maxSockets: 4 })
    ;(this.agent as any).createConnection = (o: any, done: (e: Error | null, socket?: TLSSocket) => void): void => {
      const socket = connect({ ...o, rejectUnauthorized: false, timeout: 8000 })
      socket.once('error', done)
      socket.once('timeout', () => socket.destroy(new Error('No answer')))
      socket.once('secureConnect', () => {
        socket.off('error', done)
        const now = socket.getPeerCertificate().fingerprint256 || ''
        if (s.cert && s.cert !== now) {
          socket.destroy()
          return done(new SignInError('The console has a different certificate now. If you changed the console, connect again with the password.'))
        }
        s.cert = now
        done(null, socket)
      })
    }
  }
  private close(): void { this.agent?.destroy(); this.agent = null; this.cookie = this.csrf = ''; this.signIn = null; this.lastRead = 0 }
  dispose(): void { this.close() }

  private send(method: string, path: string, body?: unknown): Promise<Answer> {
    const { host } = this.s!, m = /^(.*?)(?::(\d+))?$/.exec(host)!
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body)
      const req = request({
        host: m[1].replace(/^\[|\]$/g, ''), port: +(m[2] || 443), path, method, agent: this.agent!, timeout: 10000, servername: '',
        headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...(this.csrf ? { 'X-CSRF-Token': this.csrf } : {}) }
      }, (res) => {
        const parts: Buffer[] = []
        let size = 0
        res.on('data', (d) => { size += d.length; if (size > 32e6) req.destroy(new Error('The answer is too large')); else parts.push(d) })
        res.on('error', reject)
        res.on('end', () => {
          const token = res.headers['x-updated-csrf-token'] || res.headers['x-csrf-token']
          if (token) this.csrf = String(token)
          resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(parts) })
        })
      })
      req.on('timeout', () => req.destroy(new Error('No answer')))
      req.on('error', (e: NodeJS.ErrnoException) => reject(e instanceof SignInError ? e : new Error(`No connection to ${host}: ${e.code || e.message}`)))
      req.end(data)
    })
  }

  private login(): Promise<void> {
    return this.signIn ||= (async () => {
      this.cookie = this.csrf = ''
      await this.send('GET', '/')
      const r = await this.send('POST', '/api/auth/login', { username: this.s!.user, password: this.s!.password, rememberMe: true, token: '' })
      if (r.status === 499) throw new SignInError('This user has two-factor sign-in. Make a local user on the console.')
      if ([400, 401, 403].includes(r.status)) throw new SignInError('The console refused the user name or the password')
      if (r.status === 429) throw new SignInError('Too many sign-ins. Wait some minutes, then connect again.')
      if (r.status !== 200) throw new Error(`The console answered with error ${r.status}`)
      this.cookie = [r.headers['set-cookie'] || []].flat().map((c) => c.split(';')[0]).join('; ')
      if (!this.cookie) throw new Error('This address is not a UniFi console')
    })().finally(() => { this.signIn = null })
  }

  ready(): boolean { return !!this.s && !this.blocked }
  private call(method: string, path: string, body?: unknown): Promise<Buffer> { return this.raw(method, API + path, body) }
  async raw(method: string, path: string, body?: unknown): Promise<Buffer> {
    if (!this.s) throw new Error('The UniFi console is not connected. Set it up in the editor.')
    if (this.blocked) throw new Error(this.message)
    try {
      if (!this.cookie) await this.login()
      let r = await this.send(method, path, body)
      if (r.status === 401) { await this.login(); r = await this.send(method, path, body) }
      if (r.status === 403) throw new Error('This UniFi user does not have the permission for this')
      if (r.status === 404) throw new Error(path.startsWith(API) ? 'The console does not know this function or camera' : 'The console does not know this function')
      if (r.status < 200 || r.status > 299) {
        let why = ''
        try { const d = JSON.parse(r.body.toString()); why = String([d.meta?.msg, d.error, d.message, d.issues?.[0]?.message].filter((v) => typeof v === 'string')[0] || '') } catch { /* no reason in the answer */ }
        console.warn(`UniFi ${method} ${path.split('?')[0]}: ${r.status}`, r.body.toString().slice(0, 600))
        throw new Error(`The console answered with error ${r.status}${why ? ': ' + why.slice(0, 120) : ''}`)
      }
      return r.body
    } catch (e) {
      if (e instanceof SignInError) { this.blocked = true; this.state = 'error'; this.message = e.message; this.onChange() }
      throw e
    }
  }
  private async json(method: string, path: string, body?: unknown): Promise<any> {
    const b = await this.call(method, path, body)
    try { return b.length ? JSON.parse(b.toString()) : null } catch { throw new Error('This address is not a UniFi Protect console') }
  }

  /** Reads the camera list again, if the last one is old. */
  refresh(): void { if (this.s && !this.s.noCameras && !this.blocked && Date.now() - this.lastRead > (this.state === 'ready' ? 60000 : 15000)) void this.read() }
  private read(): Promise<void> {
    return this.reading ||= (async () => {
      this.lastRead = Date.now()
      const before = JSON.stringify(this.status())
      try {
        const raw = await this.json('GET', '/cameras')
        if (!Array.isArray(raw)) throw new Error('This address is not a UniFi Protect console')
        const old = this.list
        this.list = new Map(raw.filter((c) => typeof c?.id === 'string' && /^[\w-]{1,64}$/.test(c.id) && c.isAdopted !== false).slice(0, 60).map((c): [string, Known] => {
          const f = c.featureFlags || {}
          return [c.id, { id: c.id, name: String(c.name || c.marketName || 'Camera').slice(0, 60), online: c.state === 'CONNECTED', ptz: !!f.isPtz, pan: f.pan, tilt: f.tilt, zoom: f.zoom, zoomNow: old.get(c.id)?.zoomNow || 0 }]
        }).sort((a, b) => a[1].name.localeCompare(b[1].name)))
        this.state = 'ready'
        this.message = ''
      } catch (e) { this.state = 'error'; this.message = (e as Error).message }
      if (JSON.stringify(this.status()) !== before) this.onChange()
    })().finally(() => { this.reading = null })
  }

  private camera(id: unknown): Known {
    const c = this.list.get(String(id))
    if (!c) throw new Error(this.message || 'This camera does not exist now')
    return c
  }

  /** A picture from now, as a data URL. Two screens share one request. */
  picture(id: unknown, size: unknown): Promise<string> {
    const c = this.camera(id), w = size === 'large' ? 640 : 320, key = `${c.id} ${w}`
    let p = this.pictures.get(key)
    if (!p) {
      p = this.call('GET', `/cameras/${c.id}/snapshot?ts=${Date.now()}&force=true&w=${w}&h=${(w * 9) / 16}`).then((b) => {
        if (b[0] !== 0xff || b[1] !== 0xd8) throw new Error('No picture')
        return 'data:image/jpeg;base64,' + b.toString('base64')
      }).finally(() => this.pictures.delete(key))
      this.pictures.set(key, p)
    }
    return p
  }

  async presets(id: unknown): Promise<CameraPreset[]> {
    const c = this.camera(id)
    if (!c.ptz) return []
    const [list] = await Promise.all([this.json('GET', `/cameras/${c.id}/ptz/preset`), this.position(c)])
    return (Array.isArray(list) ? list : []).filter((p) => Number.isInteger(p?.slot) && p.slot >= 0).slice(0, 20).map((p) => ({ slot: p.slot, name: String(p.name || `Preset ${p.slot + 1}`).slice(0, 40) }))
  }
  private async position(c: Known): Promise<void> {
    const p = await this.json('GET', `/cameras/${c.id}/ptz/position`).catch(() => null)
    if (typeof p?.steps?.zoom === 'number') c.zoomNow = p.steps.zoom
  }

  async ptz(p: any): Promise<void> {
    const c = this.camera(p?.id)
    if (!c.ptz) throw new Error(`${c.name} cannot move`)
    if (p.op === 'goto') {
      const slot = Number(p.slot)
      if (!Number.isInteger(slot) || slot < -1 || slot > 99) return
      await this.call('POST', `/cameras/${c.id}/ptz/goto/${slot}`) // -1 is the home position
      setTimeout(() => void this.position(c).catch(() => {}), 4000)
      return
    }
    if (p.op === 'stop') return this.drive(c, 0, 0, 0)
    const dir = (v: unknown): number => Math.sign(Number(v) || 0)
    if (p.op === 'zoom') {
      if (!width(c.zoom?.steps)) throw new Error(`${c.name} cannot zoom`)
      return this.drive(c, 0, 0, p.in ? 1 : -1)
    }
    if (p.op === 'move') return this.drive(c, dir(p.x) * (this.s!.flipX ? -1 : 1), dir(p.y) * (this.s!.flipY ? -1 : 1), 0)
  }

  /**
   * Moves like the joystick of the Protect page: the camera moves until it gets a stop. The screen repeats the message
   * while the user holds a button. Without a new message, this stops the camera, because the console waits 20 seconds.
   */
  private async drive(c: Known, x: number, y: number, z: number): Promise<void> {
    let m = this.motors.get(c.id)
    if (!m) { if (!x && !y && !z) return; this.motors.set(c.id, m = { x, y, z, start: Date.now(), guard: undefined, running: false, zoomed: false }) }
    Object.assign(m, { x, y, z })
    clearTimeout(m.guard)
    if (x || y || z) m.guard = setTimeout(() => void this.drive(c, 0, 0, 0).catch(() => {}), 1000)
    if (m.running) return // the loop below uses the new values
    m.running = true
    const moving = (): boolean => !!(m.x || m.y || m.z), send = (vx: number, vy: number, vz: number): Promise<Buffer> => this.call('POST', `/cameras/${c.id}/move`, { type: 'continuous', payload: { x: vx, y: vy, z: vz } })
    const range = width(c.zoom?.steps), most = Math.max(1, c.zoom?.ratio || 1)
    const factor = range ? Math.max(1, 1 + ((c.zoomNow - (c.zoom?.steps?.min || 0)) / range) * (most - 1)) : 1
    const stop = async (): Promise<void> => { for (let i = 0; ; i++) try { await send(0, 0, 0); return } catch (e) { if (i === 2) throw e } }
    try {
      // The outer loop is for a new press during the stop.
      while (moving()) {
        m.start = Date.now()
        try {
          while (moving()) {
            // Slow at the start and when zoomed in, for small corrections.
            const speed = Math.round((Date.now() - m.start < 1000 ? 350 : 700) / Math.sqrt(factor))
            if (m.z) m.zoomed = true
            await send(m.x * speed, m.y * speed, m.z * 500)
            await new Promise((r) => setTimeout(r, 200)) // a short tap also moves a little
          }
        } finally { await stop() }
      }
    } finally {
      clearTimeout(m.guard)
      this.motors.delete(c.id)
      if (m.zoomed) setTimeout(() => void this.position(c).catch(() => {}), 500)
    }
  }
}
