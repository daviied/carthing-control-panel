import { Agent, request } from 'node:https'
import { connect, TLSSocket } from 'node:tls'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Camera, CameraPreset, ProtectStatus } from '../shared/types'

const API = '/proxy/protect/api'
const HOST = /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?$/i

interface Saved { host: string; user: string; password: string; cert: string; flipX: boolean; flipY: boolean }
interface Range { steps?: { min?: number; max?: number }; degrees?: { min?: number; max?: number }; ratio?: number }
interface Known extends Camera { pan?: Range; tilt?: Range; zoom?: Range; zoomNow: number }
interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }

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
  private moving = new Set<string>()
  private pictures = new Map<string, Promise<string>>()

  /** The password is not in config.json, because users export and share that file. */
  constructor(private file: string, private onChange: () => void) {
    try {
      const s = JSON.parse(readFileSync(file, 'utf8'))
      if (s?.host && s.user && s.password && s.cert) { this.s = s; this.state = 'connecting'; this.open() }
    } catch { /* not set up */ }
  }

  status(): ProtectStatus {
    return { state: this.state, message: this.message, host: this.s?.host || '', user: this.s?.user || '', flipX: !!this.s?.flipX, flipY: !!this.s?.flipY, cameras: this.cameras() }
  }
  cameras(): Camera[] { return [...this.list.values()].map(({ id, name, online, ptz }) => ({ id, name, online, ptz })) }

  async command(c: any): Promise<ProtectStatus> {
    if (c?.op === 'remove') {
      rmSync(this.file, { force: true })
      this.close(); this.s = null; this.list.clear(); this.state = 'off'; this.message = ''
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
    await this.read()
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

  private async call(method: string, path: string, body?: unknown): Promise<Buffer> {
    if (!this.s) throw new Error('UniFi Protect is not connected. Set it up in the editor.')
    if (this.blocked) throw new Error(this.message)
    try {
      if (!this.cookie) await this.login()
      let r = await this.send(method, API + path, body)
      if (r.status === 401) { await this.login(); r = await this.send(method, API + path, body) }
      if (r.status === 403) throw new Error('This UniFi user does not have the permission for this')
      if (r.status === 404) throw new Error('The console does not know this function or camera')
      if (r.status < 200 || r.status > 299) throw new Error(`The console answered with error ${r.status}`)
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
  refresh(): void { if (this.s && !this.blocked && Date.now() - this.lastRead > (this.state === 'ready' ? 60000 : 15000)) void this.read() }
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
    // A held button sends many steps. Skip a step while the console works on the last one.
    if (this.moving.has(c.id)) return
    this.moving.add(c.id)
    try {
      const min = c.zoom?.steps?.min || 0, range = width(c.zoom?.steps), most = Math.max(2, c.zoom?.ratio || 22)
      const factor = range ? 1 + ((c.zoomNow - min) / range) * (most - 1) : 1
      if (p.op === 'zoom') {
        if (!range) throw new Error(`${c.name} cannot zoom`)
        const next = Math.max(1, Math.min(most, p.in ? factor * 1.25 : factor / 1.25))
        const zoomPos = Math.round(min + ((next - 1) / (most - 1)) * range)
        await this.call('POST', `/cameras/${c.id}/move`, { type: 'zoom', payload: { zoomPos, zoomSpeed: 100 } })
        c.zoomNow = zoomPos
      } else if (p.op === 'move') {
        // About 6 degrees, and less when the camera is zoomed in. Without data from the camera, use the values of the G4 PTZ.
        const step = (dir: unknown, r: Range | undefined, def: number, flip: boolean): number => {
          const k = width(r?.steps) && width(r?.degrees) ? width(r?.steps) / width(r?.degrees) : def
          return Math.max(-4095, Math.min(4095, Math.round(Math.sign(Number(dir) || 0) * (flip ? -1 : 1) * Math.max(1, (6 / factor) * k)))) || 0
        }
        const panPos = step(p.x, c.pan, 98, this.s!.flipX), tiltPos = step(p.y, c.tilt, 89, this.s!.flipY)
        if (panPos || tiltPos) await this.call('POST', `/cameras/${c.id}/move`, { type: 'relative', payload: { panPos, tiltPos, panSpeed: 10, tiltSpeed: 10, scale: 0 } })
      }
    } finally { this.moving.delete(c.id) }
  }
}
