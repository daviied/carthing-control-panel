import { cpus } from 'node:os'
import { join } from 'node:path'
import { Action, AudioState, Config, EMPTY_STATE, levelOf, PanelState, ScreenAction, Song, Target, targetName } from '../shared/types'
import { expand } from '../shared/vars'
import { Backend } from './platform/types'
import { autoOf, projectTiles, qosTiles, usesAuto } from '../shared/projects'
import { GitHub } from './github'
import { Projects } from './projects'
import { Stocks } from './stocks'
import { UnifiNetwork } from './network'
import { output } from './platform/run'

const STOPPED = 'stopped'
const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(new Error(STOPPED))
  const stop = (): void => { clearTimeout(t); reject(new Error(STOPPED)) }
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
  signal.addEventListener('abort', stop, { once: true })
})

/** Where an action list started, and how it stops */
interface Run { from: string | null; tile?: string; signal: AbortSignal; depth: number }

/** Runs actions and keeps the current state. It does not know about DeskThing. */
export class Panel {
  state: PanelState = structuredClone(EMPTY_STATE)
  song: Song | null = null
  private commands = new Map<string, { command: string; at: number; running: boolean }>()
  private all = new AbortController() // stops everything that runs
  private loops = new Map<string, AbortController>()
  private stocks = new Stocks(() => this.config(), this.state.stocks, () => this.onState())
  github: GitHub
  network: UnifiNetwork | null = null
  projects: Projects
  private timers: NodeJS.Timeout[] = []
  private wanted = new Map<Target, number>()
  private sending = new Set<Target>()
  private lastSet = 0
  private lastCpu = this.cpuTimes()
  private lastNet: { rx: number; tx: number; at: number } | null = null
  private busy = new Set<string>()

  constructor(public backend: Backend, public config: () => Config, private onState: () => void, private onScreen: (a: ScreenAction) => void, private onError: (e: Error) => void, folder: string) { this.github = new GitHub(join(folder, 'github.json'), () => this.config(), this.state.builds, () => this.onState())
    this.projects = new Projects(join(folder, 'projects.json'), () => usesAuto(this.config()), this.github, (l) => { this.state.projects = l; this.onState() })
    this.github.more = () => this.projects.repos()
  }

  start(): void {
    if (this.timers.length) return
    const every = (ms: number, name: string, fn: () => Promise<unknown>): void => {
      const tick = async (): Promise<void> => {
        if (this.busy.has(name)) return
        this.busy.add(name)
        try { await fn() } catch { /* a missing sensor or tool must not stop the others */ } finally { this.busy.delete(name) }
      }
      void tick()
      this.timers.push(setInterval(tick, ms))
    }
    every(1500, 'audio', () => this.refreshAudio())
    every(2000, 'sys', () => this.refreshSys())
    every(5000, 'slow', () => this.refreshSlow())
    every(500, 'commands', async () => this.refreshCommands())
    every(3000, 'projects', () => this.projects.refresh())
    every(1000, 'github', () => this.github.refresh())
    every(1000, 'unifi', async () => this.network?.refresh())
    every(1000, 'stocks', () => this.stocks.refresh())
  }
  stop(): void { this.timers.forEach(clearInterval); this.timers = [] }
  dispose(): void { this.stop(); this.stopMacros(); this.backend.dispose() }

  async refreshAudio(): Promise<AudioState> {
    const started = Date.now()
    const audio = await this.backend.audio()
    // Do not replace a level that the user changes now with an older reading.
    if (!this.sending.size && this.lastSet < started - 300) { this.state.audio = audio; this.onState() }
    return audio
  }

  private cpuTimes(): { idle: number; total: number } {
    let idle = 0, total = 0
    for (const c of cpus()) { idle += c.times.idle; total += Object.values(c.times).reduce((a, b) => a + b, 0) }
    return { idle, total }
  }
  private async refreshSys(): Promise<void> {
    const now = this.cpuTimes(), dt = now.total - this.lastCpu.total
    if (dt > 0) this.state.sys.cpu = Math.round((1 - (now.idle - this.lastCpu.idle) / dt) * 100)
    this.lastCpu = now
    const [ram, net] = await Promise.all([this.backend.ram().catch(() => null), this.backend.net().catch(() => null)])
    this.state.sys.ram = ram
    const at = Date.now()
    if (net && this.lastNet) {
      const s = (at - this.lastNet.at) / 1000
      this.state.sys.rx = Math.max(0, (net.rx - this.lastNet.rx) / s)
      this.state.sys.tx = Math.max(0, (net.tx - this.lastNet.tx) / s)
    }
    this.lastNet = net && { ...net, at }
    this.onState()
  }
  private async refreshSlow(): Promise<void> {
    const [gpu, temp] = await Promise.all([this.backend.gpu().catch(() => null), this.backend.temp().catch(() => null)])
    this.state.sys.gpu = gpu
    this.state.sys.temp = temp
  }

  private async level(target: Target) {
    const now = levelOf(this.state.audio, target)
    if (now) return now
    this.state.audio = await this.backend.audio()
    const l = levelOf(this.state.audio, target)
    if (!l) throw new Error(target.startsWith('app:') ? `${targetName(target)} does not play audio` : `${targetName(target)} is not available`)
    return l
  }

  /** Changes a level by some percent. Fast dial turns are merged into one system call. */
  async adjust(target: Target, delta: number): Promise<void> {
    if (!isFinite(delta)) return
    const l = await this.level(target)
    if (l.muted && delta > 0) await this.setMute(target, false)
    l.volume = Math.max(0, Math.min(100, Math.round(l.volume + delta)))
    this.wanted.set(target, l.volume)
    this.lastSet = Date.now()
    this.onState()
    if (this.sending.has(target)) return
    this.sending.add(target)
    try {
      while (this.wanted.has(target)) {
        const v = this.wanted.get(target)!
        this.wanted.delete(target)
        await this.backend.setVolume(target, v)
        this.lastSet = Date.now()
      }
    } finally { this.sending.delete(target) }
  }

  private async setMute(target: Target, muted: boolean): Promise<void> {
    const l = await this.level(target)
    l.muted = muted
    this.lastSet = Date.now()
    this.onState()
    await this.backend.setMute(target, muted)
    this.lastSet = Date.now()
  }
  async toggleMute(target: Target): Promise<void> { await this.setMute(target, !(await this.level(target)).muted) }

  /** Runs the commands of the buttons that show a command output. */
  private refreshCommands(): void {
    const tiles = this.config().pages.flatMap((p) => p.tiles).filter((t) => t.show === 'result' && t.command?.trim())
    for (const id of this.commands.keys()) if (!tiles.some((t) => t.id === id)) { this.commands.delete(id); delete this.state.results[id] }
    for (const t of tiles) {
      let c = this.commands.get(t.id)
      if (!c || c.command !== t.command) this.commands.set(t.id, c = { command: t.command!, at: 0, running: false })
      if (c.running || Date.now() - c.at < (t.every || 10) * 1000) continue
      const mine = c
      mine.running = true
      mine.at = Date.now()
      void output(mine.command).catch((e) => { console.warn('Display command:', e.message); return 'Error' }).then((text) => {
        mine.running = false
        if (this.commands.get(t.id) !== mine || this.state.results[t.id] === text) return
        this.state.results[t.id] = text
        this.onState()
      })
    }
  }

  /** "auto1" to the repository of the newest project */
  repo(name: string): string { const n = autoOf(name); return n === null ? name : this.state.projects[n]?.repo || '' }

  /** A press runs the next step. "from" is the screen, for actions that change the screen. */
  async pressTile(id: string, hold = false, from: string | null = null): Promise<string | void> {
    const tile = [...this.config().pages.flatMap((p) => p.tiles), ...projectTiles(this.state.projects), ...qosTiles(this.state.qos)].find((t) => t.id === id)
    if (!tile) throw new Error('This button does not exist now')
    if (hold) return this.runList(tile.hold, from, id)
    const now = (this.state.steps[id] || 0) % tile.steps.length
    if (tile.steps.length > 1) { this.state.steps[id] = (now + 1) % tile.steps.length; this.onState() }
    else delete this.state.steps[id]
    return this.runList(tile.steps[now], from, id)
  }

  /** Runs actions in sequence. An error stops the list. */
  async runList(list: Action[], from: string | null = null, tile?: string): Promise<string | void> {
    try { return await this.runActions(list, { from, tile, signal: this.all.signal, depth: 0 }) } catch (e) {
      if ((e as Error).message !== STOPPED) throw e
    }
  }

  /** Stops all loops, and all lists between two actions. */
  stopMacros(): void {
    this.all.abort()
    this.all = new AbortController()
    for (const l of this.loops.values()) l.abort()
  }

  private async runMacro(a: Extract<Action, { type: 'macro' }>, run: Run): Promise<string | void> {
    const macro = this.config().macros.find((m) => m.id === a.macro)
    if (!macro) throw new Error('No macro is set. Select one in the editor.')
    if (run.depth >= 5) throw new Error(`The macro ${macro.name} starts itself`)
    if (a.mode === 'times') {
      for (let i = 0; i < a.times; i++) await this.runActions(macro.actions, { ...run, depth: run.depth + 1 })
      return
    }
    const old = this.loops.get(macro.id)
    if (old) { old.abort(); return `${macro.name} stopped` }
    const stop = new AbortController()
    this.loops.set(macro.id, stop)
    this.state.loops = [...this.state.loops, macro.name]
    this.onState()
    // Do not wait for the loop, because it has no end.
    void (async () => {
      try {
        for (;;) {
          // Read the macro again each time, so that a change or a delete in the editor has an effect.
          const now = this.config().macros.find((m) => m.id === a.macro)
          if (!now) break
          await this.runActions(now.actions, { ...run, signal: stop.signal, depth: run.depth + 1 })
          await wait(50, stop.signal) // an empty loop must not use all of the processor
        }
      } catch (e) { if ((e as Error).message !== STOPPED) this.onError(new Error(`${macro.name} stopped: ${(e as Error).message}`)) } finally {
        this.loops.delete(macro.id)
        this.state.loops = this.state.loops.filter((n) => n !== macro.name)
        this.onState()
      }
    })()
    return `${macro.name} runs. Press again to stop.`
  }

  private async runActions(list: Action[], run: Run): Promise<string | void> {
    let message: string | undefined
    for (const a of list) {
      if (run.signal.aborted) throw new Error(STOPPED)
      message = (await this.runAction(a, run)) || message
    }
    return message
  }

  /** Runs one action. Can return a short message for the user. */
  private async runAction(a: Action, run: Run): Promise<string | void> {
    const b = this.backend, { from, tile } = run
    const auto = a.type === 'claude' ? autoOf(a.chat) : a.type === 'build' ? autoOf(a.repo) : null
    if (auto !== null) {
      const p = this.state.projects[auto]
      if (!p || !(a.type === 'claude' ? p.chat : p.repo)) throw new Error('There is no project here now')
      this.projects.used(auto)
    }
    switch (a.type) {
      case 'build': {
        if (a.view === 'progress') return this.onScreen({ action: a, to: from })
        const repo = this.repo(a.repo).split('@')[0]
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('No repository is set. Set it in the editor.')
        return b.open(`https://github.com/${repo}${a.view === 'builds' ? '/actions' : ''}`)
      }
      case 'unifi': if (!this.network) throw new Error('UniFi is not available'); return this.network.run(a)
      case 'media': return b.media(a.cmd)
      case 'hotkey': return b.hotkey(a.keys)
      case 'text': return b.text(expand(a.text, { state: this.state, song: this.song, tile }))
      case 'open': if (!a.target.trim()) throw new Error('Nothing to open. Set a target in the editor.'); return b.open(a.target.trim())
      case 'launch': if (!a.target) throw new Error('No program is set. Select one in the editor.'); await (a.args?.trim() ? b.launch(a.target, a.name, a.args.trim()) : b.open(a.target)); return `Opening ${a.name || 'program'}`
      case 'command': if (!a.command.trim()) throw new Error('No command is set'); return b.command(a.command)
      case 'delay': return wait(a.ms, run.signal)
      case 'macro': return this.runMacro(a, run)
      case 'stopmacros': return this.stopMacros()
      case 'mute': return this.toggleMute(a.target)
      case 'level': return this.adjust(a.target, a.mode === 'set' ? a.value - (await this.level(a.target)).volume : a.mode === 'up' ? a.value : -a.value)
      case 'dial': case 'page': case 'music': case 'camera': case 'claude': return this.onScreen({ action: a, to: from })
      case 'setvar': {
        if (!a.name) throw new Error('The variable has no name. Set it in the editor.')
        const old = this.state.vars[a.name] || '', value = expand(a.value, { state: this.state, song: this.song, tile })
        this.state.vars[a.name] = a.mode === 'toggle' ? (old === 'yes' ? 'no' : 'yes') : a.mode === 'add' ? String(Math.round(((parseFloat(old) || 0) + (parseFloat(value) || 0)) * 1e6) / 1e6) : value
        return this.onState()
      }
      case 'system': return a.cmd === 'lock' ? b.lock() : a.cmd === 'sleep' ? b.sleep() : b.screenshot().then(() => 'Screenshot saved')
      case 'output': {
        const outs = (await b.audio()).outputs
        if (!outs.length) throw new Error('No audio outputs found')
        const next = a.device === 'next' ? outs[(outs.findIndex((o) => o.active) + 1) % outs.length] : outs.find((o) => o.id === a.device)
        if (!next) throw new Error('This audio output is not connected')
        await b.setOutput(next.id)
        this.lastSet = 0
        void this.refreshAudio().catch(() => {})
        return next.name
      }
    }
  }
}
