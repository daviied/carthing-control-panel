import { ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { KEYS, Mod, parseCombo } from '../../shared/keys'
import { Backend } from './types'
import { HELPER_PS1 } from './win-helper'
import { nvidiaGpu, osRam, pct, shell } from './run'

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

export class Helper {
  private child: ChildProcess | null = null
  private pending = new Map<number, Pending>()
  private next = 1
  constructor(private file: string, private exe = 'powershell.exe') {}

  private start(): ChildProcess {
    if (this.child) return this.child
    const child = spawn(this.exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.file], { windowsHide: true })
    let stderr = ''
    child.stderr!.on('data', (d) => { stderr = (stderr + d).slice(-500) })
    child.stdin!.on('error', () => {})
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let msg: any
      try { msg = JSON.parse(line) } catch { return }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error))
    })
    const end = (err?: Error): void => {
      if (this.child !== child) return
      this.child = null
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(err?.message || stderr.trim().split('\n')[0] || 'The Windows helper stopped')) }
      this.pending.clear()
    }
    child.on('error', end)
    child.on('exit', () => end())
    return (this.child = child)
  }

  call(op: string, args: object = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.next++
      const child = this.start()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Windows did not answer'))
        child.kill() // The next call starts a new helper.
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      // ASCII only, so the console code page has no effect.
      const json = JSON.stringify({ ...args, op, id_: id }).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      child.stdin!.write(json + '\n')
    })
  }
  dispose(): void { this.child?.stdin?.end(); this.child?.kill(); }
}

const VK_MOD: Record<Mod, number> = { ctrl: 0x11, alt: 0x12, shift: 0x10, meta: 0x5b }
const VK_MEDIA = { playpause: 0xb3, next: 0xb0, prev: 0xb1, stop: 0xb2 }

export function windows(exe?: string): Backend {
  const file = join(mkdtempSync(join(tmpdir(), 'control-panel-')), 'helper.ps1')
  writeFileSync(file, '\ufeff' + HELPER_PS1)
  const fast = new Helper(file, exe)
  const slow = new Helper(file, exe) // GPU counters are slow and must not block the dial
  const flow = (t: string): object => (t.startsWith('app:') ? { app: t.slice(4) } : { flow: t === 'mic' ? 1 : 0 })
  let nvidia = true
  return {
    audio: () => fast.call('audio'),
    setVolume: (t, v) => fast.call('volume', { ...flow(t), value: v / 100 }),
    setMute: (t, m) => fast.call('mute', { ...flow(t), value: m ? 1 : 0 }),
    setOutput: (id) => fast.call('output', { id }),
    media: (cmd) => fast.call('keys', { vks: [VK_MEDIA[cmd]] }),
    async hotkey(combo) {
      const { mods, key } = parseCombo(combo, false)
      await fast.call('keys', { vks: [...mods.map((m) => VK_MOD[m]), ...(key ? [KEYS[key][0]] : [])] })
    },
    text: (text) => fast.call('type', { text }),
    open: (target) => fast.call('open', { target }),
    command: shell,
    lock: () => fast.call('lock'),
    sleep: () => fast.call('sleep'),
    screenshot: () => fast.call('keys', { vks: [0x5b, 0x2c] }), // Win+PrintScreen saves to Pictures\Screenshots
    async gpu() {
      if (nvidia) try { return await nvidiaGpu() } catch { nvidia = false }
      return pct(await slow.call('gpu'))
    },
    async temp() { return null }, // Windows gives this only to administrators
    net: () => slow.call('net'),
    ram: osRam,
    async notes() { return [] },
    dispose() { fast.dispose(); slow.dispose(); rmSync(dirname(file), { recursive: true, force: true }) }
  }
}
