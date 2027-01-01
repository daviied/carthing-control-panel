import { BrowserWindow, desktopCapturer, ipcMain, IpcMainEvent, session } from 'electron'
import { Song, VideoState } from '../shared/types'

interface Options {
  page: string
  preload: string
  send: (s: VideoState) => void
  frame: (jpeg: Buffer) => void
  song: () => Song | null
  /** Ids of our own windows */
  own: () => string[]
}

const plain = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()
const PIP = /^picture[- ]in[- ]picture$/i
const VIDEO = /youtube|twitch|netflix|disney|prime video|hulu|plex|jellyfin|vimeo|\bvlc\b|\bmpv\b|videos?\b|player|celluloid|totem|\.(mp4|mkv|webm|avi|mov)\b/i

/** The best windows first. "sure" = the first one is the video. */
export function rank<T extends { name: string }>(list: T[], title: string): { list: T[]; sure: boolean } {
  const t = plain(title).slice(0, 40)
  const score = (w: T): number => (PIP.test(w.name.trim()) ? 3 : t.length > 3 && plain(w.name).includes(t) ? 2 : VIDEO.test(w.name) ? 1 : 0)
  const sorted = list.map((w) => ({ w, s: score(w) })).sort((a, b) => b.s - a.s)
  const top = sorted[0]?.s || 0
  return { list: sorted.map((x) => x.w), sure: top > 1 && sorted.filter((x) => x.s === top).length === 1 }
}

/** Shows a window of this computer on the Car Thing. */
export class Video {
  private win: BrowserWindow | null = null
  private state: VideoState = { state: 'off' }
  private known = new Map<string, string>()
  private heard = 0
  private job = 0
  private guard = setInterval(() => { if (this.state.state !== 'off' && Date.now() - this.heard > 12000) this.stop() }, 2000)
  // Wayland lets only the user select a window, in a dialog of the desktop.
  private wayland = process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)

  constructor(private o: Options) {
    const mine = (e: IpcMainEvent): boolean => !!this.win && e.sender === this.win.webContents
    ipcMain.on('video-frame', (e, d: Uint8Array) => { if (mine(e)) this.o.frame(Buffer.from(d.buffer, d.byteOffset, d.byteLength)) })
    ipcMain.on('video-on', (e) => { if (mine(e) && this.state.state === 'starting') this.set({ ...this.state, state: 'on' }) })
    ipcMain.on('video-end', (e, why: string) => { if (!mine(e)) return; if (why) console.warn('Video:', why); this.stop(why ? 'This window cannot be copied' : 'The window is closed') })
  }

  private set(s: VideoState): void { this.state = s; this.o.send(s) }

  receive(p: any): void {
    this.heard = Date.now()
    switch (p?.op) {
      case 'start': case 'list': return void this.pick(p.op === 'start')
      case 'use': {
        const name = this.known.get(String(p.id))
        if (name !== undefined) this.start(String(p.id), name)
        return
      }
      case 'ack': this.win?.webContents.send('ack'); return
      case 'whole': if (this.state.state === 'on') { this.win?.webContents.send('crop', !!p.on); this.set({ ...this.state, whole: !!p.on }) } return
      case 'keep':
        if (p.fresh) { this.o.send(this.state); this.win?.webContents.send('fresh') } else if (this.state.state === 'off') this.o.send(this.state)
        return
      case 'stop': return this.stop()
    }
  }

  private async pick(auto: boolean): Promise<void> {
    this.close()
    const job = ++this.job
    this.set({ state: 'waiting', message: this.wayland ? 'Select the video window on your computer' : 'Looking for the video…' })
    try {
      const own = this.o.own()
      const found = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: this.wayland ? { width: 0, height: 0 } : { width: 320, height: 180 } }))
        .filter((s) => !own.includes(s.id) && (this.wayland || s.name.trim()))
      if (job !== this.job) return
      if (this.wayland) return found[0] ? this.start(found[0].id, found[0].name) : this.stop('No window was selected')
      if (!found.length) return this.stop('There are no open windows. A minimized window cannot be copied.')
      const { list, sure } = rank(found, this.o.song()?.title || '')
      this.known = new Map(list.map((s) => [s.id, s.name]))
      if (auto && sure) return this.start(list[0].id, list[0].name)
      this.set({ state: 'list', windows: list.slice(0, 24).map((s) => ({ id: s.id, name: s.name.slice(0, 100), image: s.thumbnail.isEmpty() ? '' : 'data:image/jpeg;base64,' + s.thumbnail.toJPEG(70).toString('base64') })) })
    } catch (e) {
      if (job !== this.job) return
      console.warn('Video:', (e as Error).message)
      this.stop(this.wayland ? 'No window was selected' : 'The windows cannot be read')
    }
  }

  private start(id: string, name: string): void {
    this.close()
    this.job++
    const ses = session.fromPartition('capture'), ok = (p: string): boolean => p === 'media' || p === 'display-capture'
    ses.setPermissionRequestHandler((_w, p, done) => done(ok(p)))
    ses.setPermissionCheckHandler((_w, p) => ok(p))
    const win = this.win = new BrowserWindow({ show: false, width: 200, height: 120, skipTaskbar: true, webPreferences: { session: ses, preload: this.o.preload, backgroundThrottling: false, contextIsolation: true, nodeIntegration: false, sandbox: true } })
    win.webContents.on('render-process-gone', () => { if (this.win === win) this.stop('The video stopped') })
    // A picture-in-picture window has only the video.
    const whole = PIP.test(name.trim())
    this.set({ state: 'starting', name, whole })
    void win.loadFile(this.o.page).then(() => { if (this.win !== win) return; win.webContents.send('crop', whole); win.webContents.send('start', id) }).catch(() => {})
  }

  private close(): void { const w = this.win; this.win = null; w?.destroy() }
  stop(message = ''): void { this.job++; this.close(); this.set({ state: 'off', message }) }
  dispose(): void { clearInterval(this.guard); this.job++; this.close() }
}
