import { cpus } from 'node:os'
import { Action, AudioState, Config, EMPTY_STATE, levelOf, PanelState, Step, Target, targetName } from '../shared/types'
import { Backend } from './platform/types'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Runs actions and keeps the current state. It does not know about DeskThing. */
export class Panel {
  state: PanelState = structuredClone(EMPTY_STATE)
  private timers: NodeJS.Timeout[] = []
  private wanted = new Map<Target, number>()
  private sending = new Set<Target>()
  private lastSet = 0
  private lastCpu = this.cpuTimes()
  private lastNet: { rx: number; tx: number; at: number } | null = null
  private busy = new Set<string>()

  constructor(public backend: Backend, public config: () => Config, private onState: () => void) {}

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
  }
  stop(): void { this.timers.forEach(clearInterval); this.timers = [] }
  dispose(): void { this.stop(); this.backend.dispose() }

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

  pressTile(id: string): Promise<string | void> {
    const tile = this.config().pages.flatMap((p) => p.tiles).find((t) => t.id === id)
    if (!tile) throw new Error('This button does not exist now')
    return this.runAction(tile.action)
  }

  /** Runs one action. Can return a short message for the user. */
  async runAction(a: Action | Step): Promise<string | void> {
    const b = this.backend
    switch (a.type) {
      case 'media': return b.media(a.cmd)
      case 'hotkey': return b.hotkey(a.keys)
      case 'text': return b.text(a.text)
      case 'open': if (!a.target.trim()) throw new Error('Nothing to open. Set a target in the editor.'); return b.open(a.target.trim())
      case 'launch': if (!a.target) throw new Error('No program is set. Select one in the editor.'); await (a.args?.trim() ? b.launch(a.target, a.name, a.args.trim()) : b.open(a.target)); return `Opening ${a.name || 'program'}`
      case 'command': if (!a.command.trim()) throw new Error('No command is set'); return b.command(a.command)
      case 'delay': return wait(a.ms)
      case 'macro': for (const s of a.steps) { await this.runAction(s) } return
      case 'mute': return this.toggleMute(a.target)
      case 'volume': return this.toggleMute(a.target)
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
      case 'monitor': case 'nowplaying': return
    }
  }
}
