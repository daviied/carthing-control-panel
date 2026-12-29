import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { UpdateStatus } from '../shared/types'
import { env } from '../server/platform/run'

// The second address is for tests only.
const API = process.env.CONTROL_PANEL_UPDATE_URL || 'https://api.github.com/repos/daviied/carthing-control-panel'
const HOUR = 3600e3

export interface UpdateSettings {
  auto: boolean
  /** GitHub key with read access, for a private repository */
  key: string
  /** The last version that installed itself, so that a bad update does not try again and again */
  tried: string
}
export const updateDefaults = (): UpdateSettings => ({ auto: true, key: '', tried: '' })

interface Options {
  version: string
  /** false when the app runs from the source code */
  enabled: boolean
  dir: string
  settings: UpdateSettings
  save: () => void
  onChange: () => void
  /** An update waits for the user */
  onReady: (version: string) => void
  /** Closes the app, and then runs the function or starts the new version */
  quit: (then: (() => void) | 'relaunch') => void
  /** True if nobody uses the computer or the Car Thing now */
  isIdle: () => boolean
}
interface Release { version: string; name: string; url: string; sha256: string }

const parts = (v: string): number[] => v.replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
export function isNewer(a: string, b: string): boolean {
  const x = parts(a), y = parts(b)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

/** Finds new versions in the GitHub releases, downloads them, and installs them. */
export class Updater {
  private state: UpdateStatus['state'] = 'idle'
  private message = ''
  private progress = 0
  private needsKey = false
  private release: Release | null = null
  private file = ''
  private busy = false
  private timers: NodeJS.Timeout[] = []

  constructor(private o: Options) {}

  start(): void {
    if (!this.o.enabled) return
    rmSync(this.o.dir, { recursive: true, force: true }) // old downloads
    this.timers.push(setTimeout(() => void this.check(false), 20e3), setInterval(() => void this.check(false), 6 * HOUR), setInterval(() => this.maybeInstall(), 30e3))
  }
  stop(): void { for (const t of this.timers) clearTimeout(t) }

  status(): UpdateStatus {
    return {
      state: this.o.enabled ? this.state : 'off', version: this.release?.version || '', message: this.message, progress: this.progress,
      auto: this.o.settings.auto, hasKey: !!this.o.settings.key, needsKey: this.needsKey
    }
  }
  private set(state: UpdateStatus['state'], message = ''): void { this.state = state; this.message = message; this.o.onChange() }

  private async request(url: string, accept: string, timeout: number): Promise<Response> {
    const { key } = this.o.settings
    let r: Response
    try {
      // fetch removes the key when GitHub sends the download to a different server.
      r = await fetch(url, { headers: { accept, 'user-agent': 'carthing-control-panel', ...(key ? { authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(timeout) })
    } catch { throw new Error('Cannot connect to GitHub') }
    this.needsKey = r.status === 401 || r.status === 404 || (r.status === 403 && !!key)
    if (this.needsKey) throw new Error(key ? 'GitHub does not accept the key. It can be wrong or too old.' : 'The repository is private, so the app needs a GitHub key.')
    if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub has too many requests now. Try again later.' : `GitHub gives the error ${r.status}`)
    return r
  }

  /** Looks for a new version. Automatic updates also download it. */
  async check(byUser: boolean): Promise<void> {
    if (this.busy || !this.o.enabled || (this.state === 'ready' && !byUser)) return
    this.busy = true
    try {
      this.set('checking')
      const d = await (await this.request(`${API}/releases/latest`, 'application/vnd.github+json', 20e3)).json() as any
      const version = String(d.tag_name || '').replace(/^v/, '')
      if (!/^\d+\.\d+\.\d+$/.test(version) || !isNewer(version, this.o.version)) { this.release = null; this.file = ''; return this.set('current') }
      const end = process.platform === 'win32' ? '-setup.exe' : '-amd64.deb'
      const asset = (d.assets || []).find((a: any) => String(a.name).endsWith(end) && /^sha256:[0-9a-f]{64}$/.test(a.digest))
      if (!asset) throw new Error(`Version ${version} has no file for this computer`)
      if (this.file && this.release?.sha256 === asset.digest.slice(7)) return this.set('ready')
      this.release = { version, name: `carthing-control-panel-${version}${end}`, url: String(asset.url), sha256: asset.digest.slice(7) }
      this.file = ''
      if (this.o.settings.auto) await this.download(); else this.set('available')
    } catch (e) {
      console.warn('Update:', (e as Error).message)
      this.set('error', (e as Error).message)
    } finally { this.busy = false }
  }

  private async download(): Promise<void> {
    const r = this.release!
    // The key goes only to the address of this repository.
    if (!r.url.startsWith(`${API}/`)) throw new Error('The download address is not correct')
    this.progress = 0
    this.set('downloading')
    mkdirSync(this.o.dir, { recursive: true })
    const file = join(this.o.dir, r.name)
    const res = await this.request(r.url, 'application/octet-stream', HOUR)
    const total = Number(res.headers.get('content-length')) || 0
    const hash = createHash('sha256')
    let size = 0
    const count = new Transform({ transform: (d, _e, next) => { size += d.length; hash.update(d); if (total) this.progress = Math.round((size / total) * 100); next(null, d) } })
    try { await pipeline(Readable.fromWeb(res.body as any), count, createWriteStream(`${file}.part`, { mode: 0o600 })) } catch { throw new Error('The download stopped. Try again.') }
    if (hash.digest('hex') !== r.sha256) { rmSync(`${file}.part`, { force: true }); throw new Error('The downloaded file is damaged. Try again.') }
    renameSync(`${file}.part`, file)
    this.file = file
    this.set('ready')
    this.o.onReady(r.version)
  }

  /** Windows installs without questions, so wait until nobody uses the computer. Ubuntu needs the password of the user. */
  private maybeInstall(): void {
    if (process.platform !== 'win32' || this.busy || this.state !== 'ready' || !this.o.settings.auto || this.o.settings.tried === this.release?.version || !this.o.isIdle()) return
    void this.install()
  }

  async install(): Promise<void> {
    if (this.busy || !this.release) return
    this.busy = true
    try {
      if (!this.file || !existsSync(this.file)) await this.download()
      const hash = createHash('sha256')
      await pipeline(createReadStream(this.file), hash)
      if (hash.digest('hex') !== this.release.sha256) { this.file = ''; throw new Error('The downloaded file is damaged. Try again.') }
      this.o.settings.tried = this.release.version
      this.o.save()
      this.set('installing')
      const { file } = this
      if (process.platform === 'win32') {
        // The app starts again after the installer, also if the installer fails. The paths are in variables, so cmd does not read their characters.
        return this.o.quit(() => {
          spawn('cmd.exe', ['/d', '/s', '/c', '"echo begin>>%CP_LOG% & start "" /wait "%CP_SETUP%" /S --updated & call echo setup %^ERRORLEVEL%>>%CP_LOG% & dir "%CP_APP%">>%CP_LOG% 2>&1 & start "" /b /wait "%CP_APP%" --updated --enable-logging >>%CP_LOG% 2>&1 & call echo app %^ERRORLEVEL% %^TIME%>>%CP_LOG% & set>>%CP_LOG%"'], {
            detached: true, stdio: 'ignore', windowsVerbatimArguments: true, env: { ...process.env, CP_SETUP: file, CP_APP: normalize(process.execPath) }
          }).unref()
        })
      }
      if (await this.asRoot(['/usr/bin/apt-get', 'install', '-y', '-o', 'DPkg::Lock::Timeout=120', file])) this.o.quit('relaunch')
      else this.set('ready', 'The update did not start, because there was no password.')
    } catch (e) {
      console.warn('Update:', (e as Error).message)
      this.set('error', (e as Error).message)
    } finally { this.busy = false }
  }

  /** Ubuntu asks for the password in its own window. false = the user closed it */
  private asRoot(args: string[]): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const child = spawn('pkexec', args, { stdio: ['ignore', 'ignore', 'pipe'], env: env() })
      let err = ''
      child.stderr.on('data', (d) => { err = (err + d).slice(-2000) })
      child.on('error', () => reject(new Error('pkexec is not installed')))
      child.on('close', (code) => {
        if (code === 0) return resolve(true)
        if (code === 126) return resolve(false)
        reject(new Error(code === 127 ? 'Ubuntu did not permit the update' : err.trim().split('\n').filter((l) => /^E:/.test(l)).pop() || 'apt cannot install the update'))
      })
    })
  }

  /** Commands from the editor */
  async command(c: any): Promise<void> {
    if (typeof c?.auto === 'boolean') { this.o.settings.auto = c.auto; this.o.save() }
    if (typeof c?.key === 'string') {
      const key = c.key.trim()
      if (key && !/^[A-Za-z0-9_]{20,255}$/.test(key)) throw new Error('This is not a GitHub key')
      this.o.settings.key = key
      this.needsKey = false
      this.o.save()
      void this.check(true)
    }
    // These take a long time. The editor reads the status.
    if (c?.op === 'check') void this.check(true)
    if (c?.op === 'install') void this.install()
    this.o.onChange()
  }
}
