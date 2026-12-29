import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeviceStatus } from '../shared/types'
import { run } from '../server/platform/run'

const WEBAPP = '/usr/share/qt-superbird-app/webapp' // the page that the Car Thing browser shows
const NAME = 'control-panel-webapp'
const REMOTE = `/tmp/${NAME}`
export const DEVICE_PORT = 8899
const BACKLIGHT = '/sys/devices/platform/backlight/backlight/aml-bl/brightness'

type Status = Pick<DeviceStatus, 'state' | 'message'>

const deskThingRuns = (): Promise<boolean> => (process.platform === 'win32'
  ? run('tasklist', ['/FI', 'IMAGENAME eq DeskThing.exe', '/FO', 'CSV', '/NH'], 5000).then((o) => /deskthing/i.test(o), () => false)
  : run('pgrep', ['-i', '^deskthing'], 3000).then(() => true, () => false))

/**
 * Finds the Car Thing and shows the panel on it.
 * The page is in the memory of the Car Thing, and a bind mount puts it over the installed page.
 * Nothing on the disk of the Car Thing changes. A restart of the Car Thing removes all of this.
 */
export class CarThing {
  status: Status = { state: 'waiting', message: 'Connect the Car Thing to a USB port' }
  private ready = new Set<string>()
  private ignored = new Set<string>() // for example, phones
  private failed = new Map<string, number>()
  private timer: NodeJS.Timeout | undefined
  private busy: Promise<void> | null = null
  private page: string
  private version: string

  constructor(private adb: string, html: string, private hostPort: number, token: string, private brightness: () => number, private onChange: () => void) {
    this.page = html.replace('/*CONFIG*/null', JSON.stringify({ port: DEVICE_PORT, token }))
    this.version = createHash('sha1').update(this.page).digest('hex').slice(0, 12)
  }

  private set(state: Status['state'], message: string): void {
    if (this.status.state === state && this.status.message === message) return
    this.status = { state, message }
    console.log(`Car Thing: ${state}: ${message}`)
    this.onChange()
  }

  /** CONTROL_PANEL_ADB is for tests: a program, and after "|" its first argument. */
  private run = (args: string[], timeout?: number): Promise<string> => { const [cmd, ...pre] = this.adb.split('|'); return run(cmd, [...pre, ...args], timeout) }
  private shell = (serial: string, script: string): Promise<string> => this.run(['-s', serial, 'shell', script], 20000)

  start(): void {
    const tick = (): void => {
      this.busy = this.check().catch((e) => this.set('error', (e as Error).message))
      void this.busy.then(() => { this.busy = null; if (this.timer) this.timer = setTimeout(tick, 2500) })
    }
    this.timer = setTimeout(tick, 0)
  }

  /** Stops. The Car Thing goes back to the page that is installed on it. */
  async stop(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    await this.busy
    await Promise.all([...this.ready].map((s) => this.shell(s, `umount -l ${WEBAPP} && supervisorctl restart chromium`).catch(() => {})))
    if (process.platform === 'win32') await this.run(['kill-server']).catch(() => {}) // it keeps the files of the app open
    this.ready.clear()
  }

  private async check(): Promise<void> {
    // Two programs must not control the Car Thing at the same time.
    if (await deskThingRuns()) {
      this.ready.clear()
      return this.set('deskthing', 'Quit DeskThing. Two programs cannot use the Car Thing at the same time.')
    }
    const lines = (await this.run(['devices'], 15000)).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((l) => l.length >= 2)
    const online = lines.filter((l) => l[1] === 'device').map((l) => l[0])
    for (const set of [this.ready, this.ignored]) for (const s of set) if (!online.includes(s)) set.delete(s)
    for (const s of this.failed.keys()) if (!online.includes(s)) this.failed.delete(s)

    for (const serial of online) {
      if (this.ready.has(serial) || this.ignored.has(serial)) continue
      if ((this.failed.get(serial) || 0) > Date.now()) return
      if (!(await this.shell(serial, `[ -d ${WEBAPP} ] && echo yes`)).includes('yes')) { this.ignored.add(serial); continue }
      this.set('working', 'Starting the panel on the Car Thing…')
      try { await this.show(serial) } catch (e) {
        this.failed.set(serial, Date.now() + 15000)
        return this.set('error', `The Car Thing does not start the panel: ${(e as Error).message}`)
      }
      this.ready.add(serial)
    }
    if (this.ready.size) this.set('ready', 'The Car Thing is connected')
    else if (lines.some((l) => l[1].startsWith('no') || l[1] === 'unauthorized'))
      this.set('error', 'No permission for the USB device. Disconnect the Car Thing and connect it again.')
    else this.set('waiting', 'Connect the Car Thing to a USB port')
  }

  private async show(serial: string): Promise<void> {
    await this.run(['-s', serial, 'reverse', `tcp:${DEVICE_PORT}`, `tcp:${this.hostPort}`])
    const now = await this.shell(serial, `cat ${WEBAPP}/panel-version 2>/dev/null; true`)
    if (now.trim() !== this.version) {
      const dir = mkdtempSync(join(tmpdir(), 'control-panel-'))
      try {
        mkdirSync(join(dir, NAME))
        writeFileSync(join(dir, NAME, 'index.html'), this.page)
        writeFileSync(join(dir, NAME, 'panel-version'), this.version)
        // panel-version exists only on our page, so this never removes the mount of another program.
        await this.shell(serial, `[ -f ${WEBAPP}/panel-version ] && umount -l ${WEBAPP}; rm -rf ${REMOTE}; true`)
        await this.run(['-s', serial, 'push', join(dir, NAME), '/tmp/'], 60000)
      } finally { rmSync(dir, { recursive: true, force: true }) }
      // Old versions of adb do not return the exit code, so the script prints a word.
      const out = await this.shell(serial, `mount --bind ${REMOTE} ${WEBAPP} && cat ${WEBAPP}/panel-version && echo MOUNTED`)
      if (!out.includes('MOUNTED')) throw new Error(out.trim().split('\n').pop() || 'mount failed')
      await this.shell(serial, 'supervisorctl restart chromium')
    }
    await this.applyBrightness(serial).catch(() => {})
  }

  private applyBrightness(serial: string): Promise<string> {
    const raw = Math.round(245 - (this.brightness() * 244) / 100) // the device counts backwards
    return this.shell(serial, `echo ${raw} > ${BACKLIGHT}`)
  }
  async updateBrightness(): Promise<void> { await Promise.all([...this.ready].map((s) => this.applyBrightness(s))) }
  async restartScreen(): Promise<void> {
    if (!this.ready.size) throw new Error('No Car Thing is connected')
    await Promise.all([...this.ready].map((s) => this.shell(s, 'supervisorctl restart chromium')))
  }
}

