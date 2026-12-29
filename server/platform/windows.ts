import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { KEYS, Mod, parseCombo } from '../../shared/keys'
import { Backend } from './types'
import { Helper } from './helper'
import { HELPER_PS1 } from './win-helper'
import { nvidiaGpu, osRam, pct, shell } from './run'

const VK_MOD: Record<Mod, number> = { ctrl: 0x11, alt: 0x12, shift: 0x10, meta: 0x5b }
const VK_MEDIA = { playpause: 0xb3, next: 0xb0, prev: 0xb1, stop: 0xb2 }

export function windows(): Backend {
  const file = join(mkdtempSync(join(tmpdir(), 'control-panel-')), 'helper.ps1')
  writeFileSync(file, '\ufeff' + HELPER_PS1)
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]
  const fast = new Helper('powershell.exe', args, 'The Windows helper')
  const slow = new Helper('powershell.exe', args, 'The Windows helper') // GPU counters are slow and must not block the dial
  const flow = (t: string): object => (t.startsWith('app:') ? { app: t.slice(4) } : { flow: t === 'mic' ? 1 : 0 })
  let nvidia = true
  return {
    audio: () => fast.call('audio'),
    setVolume: (t, v) => fast.call('volume', { ...flow(t), value: v / 100 }),
    setMute: (t, m) => fast.call('mute', { ...flow(t), value: m ? 1 : 0 }),
    setOutput: (id) => fast.call('output', { id }),
    media: (cmd) => fast.call('keys', { vks: [VK_MEDIA[cmd]] }),
    async nowPlaying() { return null },
    async seek() { throw new Error('Seek works only on Linux now') },
    async hotkey(combo) {
      const { mods, key } = parseCombo(combo, false)
      await fast.call('keys', { vks: [...mods.map((m) => VK_MOD[m]), ...(key ? [KEYS[key][0]] : [])] })
    },
    text: (text) => fast.call('type', { text }),
    open: (target) => fast.call('open', { target }),
    async programs() {
      const list: { n: string; i: string }[] = (await slow.call('programs')) || []
      return list.map((p) => ({ name: p.n, target: `shell:AppsFolder\\${p.i}` }))
    },
    async programIcon() { return null },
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
