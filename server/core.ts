import { Server } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Song } from '../shared/types'
import { createBackend } from './platform'
import { DesktopApi, startEditor } from './editor'
import { Panel } from './panel'
import { Protect } from './protect'
import { UnifiNetwork } from './network'
import { Store } from './store'

export interface CoreOptions {
  send: (type: string, payload: unknown) => void
  /** Opens the editor for the user. Default: the browser. */
  openEditor?: (url: string) => Promise<void> | void
  /** Only in the desktop app: the Car Thing connection, and small album art. */
  desktop?: DesktopApi
  /** Only in the desktop app: shows a window of the computer on the Car Thing */
  video?: (message: unknown) => void
  claude?: (message: unknown) => void
  loadArt?: (url: string) => Promise<string | null>
}

/** All functions of the panel, without the connection to the screen. DeskThing and the desktop app both use it. */
export class Core {
  store = new Store()
  editor: { server: Server; url: string } | null = null
  panel: Panel
  protect: Protect
  private idle: NodeJS.Timeout | undefined
  private musicTimer: NodeJS.Timeout | undefined
  private song: Song | null = null
  private art: { url: string; data: string | null } = { url: '', data: null }
  private reading = false
  private build: { name: string; url: string; heard: number; timer?: NodeJS.Timeout } | null = null

  constructor(private o: CoreOptions) {
    this.protect = new Protect(join(dirname(this.store.file), 'protect.json'), () => this.sendCameras())
    let queued = false
    const state = (): void => {
      if (queued) return
      queued = true
      setTimeout(() => { queued = false; o.send('cp-state', this.panel.state) }, 40)
    }
    this.panel = new Panel(createBackend(), () => this.store.config, state, (a) => o.send('cp-do', a),
    (e) => o.send('cp-toast', { text: e.message, error: true }), dirname(this.store.file))
    this.panel.network = this.protect.other = new UnifiNetwork(this.protect, () => this.store.config, this.panel.state.unifi, state, (l) => { if (JSON.stringify(l) !== JSON.stringify(this.panel.state.qos)) { this.panel.state.qos = l; state() } })
  }

  async start(): Promise<void> {
    this.editor = await startEditor(this.store, this.panel, () => this.o.send('cp-config', this.store.config), () => this.awake(), this.o.desktop, this.protect)
    // The desktop shortcut reads this file, because the port can change.
    mkdirSync(dirname(this.store.file), { recursive: true })
    writeFileSync(join(dirname(this.store.file), 'editor-url'), this.editor.url + '\n')
    console.log(`Control Panel editor: ${this.editor.url}`)
  }

  stop(): void {
    clearTimeout(this.idle)
    clearTimeout(this.build?.timer)
    this.build = null
    clearInterval(this.musicTimer)
    this.editor?.server.close()
    this.editor?.server.closeAllConnections()
    this.panel.dispose()
    this.protect.dispose()
    this.editor = null
  }

  private sendCameras(): void { const { state, message, cameras } = this.protect.status(); this.o.send('cp-cams', { state, message, cameras }) }

  /** Runs a task for the Car Thing and shows its message or error there. */
  async attempt(fn: () => Promise<string | void> | string | void): Promise<void> {
    try {
      const message = await fn()
      if (message) this.o.send('cp-toast', { text: message, error: false })
    } catch (e) {
      console.warn('Control Panel:', (e as Error).message)
      this.o.send('cp-toast', { text: (e as Error).message, error: true })
    }
  }

  async openEditor(): Promise<string> {
    if (!this.editor) throw new Error('The editor is not running')
    await (this.o.openEditor ? this.o.openEditor(this.editor.url) : this.panel.backend.open(this.editor.url))
    return 'Editor is open on your computer'
  }

  /** Sensors run only while a screen or the editor shows them. The client sends "cp-hello" each 10 seconds. */
  private awake(): void {
    this.panel.start()
    this.protect.refresh()
    if (this.o.loadArt && !this.musicTimer) {
      void this.readMusic()
      this.musicTimer = setInterval(() => void this.readMusic(), 1000)
    }
    clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      this.panel.stop()
      clearInterval(this.musicTimer)
      this.musicTimer = undefined
    }, 25000)
  }

  /** Sends the progress of a build while the screen shows it. */
  private watchBuild(name: string): void {
    clearTimeout(this.build?.timer)
    const job = this.build = { name, url: '', heard: Date.now() } as NonNullable<Core['build']>
    // An automatic name can change to a different project, but the open view must not.
    const repo = this.panel.repo(name)
    const look = async (): Promise<void> => {
      if (this.build !== job) return
      if (Date.now() - job.heard > 12000) { this.build = null; return }
      const { view, url } = await this.panel.github.progress(repo)
      if (this.build !== job) return
      job.url = url
      this.o.send('cp-build', { ...view, name })
      job.timer = setTimeout(look, this.panel.github.wait(/Running|Waiting/.test(view.status)) * 1000)
    }
    void look()
  }

  private async readMusic(): Promise<void> {
    if (this.reading) return
    this.reading = true
    try {
      this.song = await this.panel.backend.nowPlaying().catch(() => null)
      this.panel.song = this.song
      const { artUrl = '', ...song } = this.song || {}
      this.o.send('cp-song', this.song ? song : null)
      if (artUrl !== this.art.url) {
        this.art = { url: artUrl, data: null }
        this.o.send('cp-art', null)
        if (artUrl) void this.o.loadArt!(artUrl).catch(() => null).then((data) => {
          if (this.art.url !== artUrl) return // the song changed while the picture was loading
          this.art.data = data
          this.o.send('cp-art', data)
        })
      }
    } finally { this.reading = false }
  }

  /** Handles one message from the screen. */
  receive(type: string, p: any): void {
    const panel = this.panel
    switch (type) {
      case 'cp-hello':
        this.awake()
        if (p?.full) {
          this.o.send('cp-config', this.store.config)
          this.o.send('cp-state', panel.state)
          this.sendCameras()
          if (this.art.data) this.o.send('cp-art', this.art.data)
        }
        return
      case 'cp-press': return void this.attempt(() => panel.pressTile(String(p?.id), !!p?.hold, typeof p?.from === 'string' ? p.from : null))
      case 'cp-mute': return void this.attempt(() => panel.toggleMute(String(p?.target)))
      case 'cp-volume': return void this.attempt(() => panel.adjust(String(p?.target), Number(p?.delta)))
      case 'cp-editor': return void this.attempt(() => this.openEditor())
      case 'cp-media':
        if (!['playpause', 'next', 'prev'].includes(p?.cmd)) return
        return void this.attempt(async () => { await panel.backend.media(p.cmd); setTimeout(() => void this.readMusic(), 250) })
      // The screen asks for each picture, thus nothing runs when it shows no camera.
      case 'cp-cam-get': {
        const id = String(p?.id), reply = (data: string, error = ''): void => this.o.send('cp-cam-pic', { id, data, error })
        return void (async () => this.protect.picture(id, p?.size))().then((d) => reply(d), (e) => reply('', e.message))
      }
      case 'cp-cam-open': return void this.attempt(async () => this.o.send('cp-cam-presets', { id: String(p?.id), presets: await this.protect.presets(p?.id) }))
      case 'cp-video': return this.o.video?.(p)
      case 'cp-claude': return this.o.claude?.(p)
      case 'cp-build': {
        const name = String(p?.repo || '').slice(0, 150)
        if (p?.op === 'open' || (p?.op === 'keep' && this.build?.name !== name)) return this.watchBuild(name)
        if (p?.op === 'keep' && this.build) this.build.heard = Date.now()
        else if (p?.op === 'stop') { clearTimeout(this.build?.timer); this.build = null }
        else if (p?.op === 'page' && /^https:\/\/github\.com\//.test(this.build?.url || '')) { const { url } = this.build!; return void this.attempt(async () => { await panel.backend.open(url); return 'The build is open on your computer' }) }
        return
      }
      case 'cp-ptz': return void this.attempt(() => this.protect.ptz(p))
      case 'cp-seek': {
        const s = Number(p?.seconds)
        if (isFinite(s) && s >= 0) void this.attempt(async () => { await panel.backend.seek(s); await this.readMusic() })
      }
    }
  }
}
