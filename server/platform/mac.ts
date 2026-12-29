import { readdir } from 'node:fs/promises'
import { AudioState } from '../../shared/types'
import { KEYS, Mod, parseCombo } from '../../shared/keys'
import { Backend } from './types'
import { pct, run, shell, splitArgs } from './run'

const osa = (script: string, ...args: string[]): Promise<string> => run('osascript', ['-e', script, ...args])
const MODS: Record<Mod, string> = { ctrl: 'control down', alt: 'option down', shift: 'shift down', meta: 'command down' }
const MEDIA = { playpause: 16, next: 17, prev: 18, stop: 16 }
const SWITCH = 'SwitchAudioSource'

// Posts a media key event, the same as the keyboard sends.
const mediaScript = (key: number): string => `
ObjC.import('Cocoa');
[0xa, 0xb].forEach(function (s) {
  var e = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(
    14, {x: 0, y: 0}, s << 8, 0, 0, $(), 8, (${key} << 16) | (s << 8), -1);
  $.CGEventPost(0, e.CGEvent);
});`

export function mac(): Backend {
  let micBefore = 75
  const outputs = async (): Promise<AudioState['outputs']> => {
    try {
      const [all, cur] = await Promise.all([run(SWITCH, ['-a', '-t', 'output']), run(SWITCH, ['-c', '-t', 'output'])])
      return all.split('\n').filter(Boolean).map((name) => ({ id: name, name, active: name === cur.trim() }))
    } catch { return [] }
  }
  const noApps = (target: string): void => {
    if (target.startsWith('app:')) throw new Error('macOS does not support volume for each app')
  }
  return {
    async audio() {
      const s = await osa('get volume settings')
      const num = (k: string): number | null => { const m = s.match(new RegExp(`${k} volume:(\\d+)`)); return m ? +m[1] : null }
      const out = num('output'), inp = num('input')
      if (inp) micBefore = inp
      return {
        master: out === null ? null : { volume: out, muted: /output muted:true/.test(s) },
        mic: inp === null ? null : { volume: inp, muted: inp === 0 },
        apps: [], outputs: await outputs()
      }
    },
    async setVolume(target, v) {
      noApps(target)
      await osa(`set volume ${target === 'mic' ? 'input' : 'output'} volume ${Math.round(v)}`)
    },
    async setMute(target, muted) {
      noApps(target)
      if (target === 'mic') await osa(`set volume input volume ${muted ? 0 : micBefore}`)
      else await osa(`set volume output muted ${muted}`)
    },
    async setOutput(id) { await run(SWITCH, ['-t', 'output', '-s', id]) },
    async media(cmd) { await run('osascript', ['-l', 'JavaScript', '-e', mediaScript(MEDIA[cmd])]) },
    async nowPlaying() { return null },
    async seek() { throw new Error('Seek works only on Linux now') },
    async hotkey(combo) {
      const { mods, key } = parseCombo(combo, true)
      if (!key) throw new Error('Add a main key to the shortcut')
      if (KEYS[key][1] < 0) throw new Error(`macOS does not have the ${key} key`)
      await osa(`tell application "System Events" to key code ${KEYS[key][1]}${mods.length ? ` using {${mods.map((m) => MODS[m]).join(', ')}}` : ''}`)
    },
    async text(text) {
      await run('osascript', ['-e', 'on run argv', '-e', 'tell application "System Events" to keystroke (item 1 of argv)', '-e', 'end run', '--', text], 30000)
    },
    async open(target) {
      const isApp = !/[/:]/.test(target)
      const path = target.replace(/^~(?=\/)/, process.env.HOME || '~')
      await run('open', isApp ? ['-a', target] : [path])
    },
    async launch(target, _name, args) { await run('open', ['-a', target, '--args', ...splitArgs(args)]) },
    async programs() {
      const dirs = ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities', `${process.env.HOME}/Applications`]
      const lists = await Promise.all(dirs.map(async (d) =>
        (await readdir(d).catch(() => [] as string[])).filter((f) => f.endsWith('.app')).map((f) => ({ name: f.slice(0, -4), target: `${d}/${f}` }))))
      return lists.flat()
    },
    async programIcon() { return null },
    command: shell,
    async lock() { await osa('tell application "System Events" to key code 12 using {control down, command down}') },
    async sleep() { await run('pmset', ['sleepnow']) },
    async screenshot() { await run('screencapture', [`${process.env.HOME}/Desktop/Screenshot-${Date.now()}.png`]) },
    async gpu() {
      const m = (await run('ioreg', ['-r', '-d', '1', '-c', 'IOAccelerator'])).match(/"Device Utilization %"=(\d+)/)
      return m ? pct(+m[1]) : null
    },
    async temp() { return null }, // macOS gives this only to root
    async net() {
      let rx = 0, tx = 0
      for (const line of (await run('netstat', ['-ibn'])).split('\n')) {
        const c = line.trim().split(/\s+/)
        if (/^en\d+$/.test(c[0]) && c[2]?.startsWith('<Link') && c.length >= 11) { rx += +c[6]; tx += +c[9] }
      }
      return { rx, tx }
    },
    async ram() {
      const [vm, total] = await Promise.all([run('vm_stat', []), run('sysctl', ['-n', 'hw.memsize'])])
      const page = +(vm.match(/page size of (\d+)/)?.[1] || 4096)
      const n = (k: string): number => +(vm.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] || 0)
      return pct(((n('Pages active') + n('Pages wired down') + n('Pages occupied by compressor')) * page * 100) / +total)
    },
    async notes() {
      const n = ['Allow DeskThing in System Settings > Privacy & Security > Accessibility for hotkeys, media keys, and lock. Screenshots need Screen Recording.']
      try { await run(SWITCH, ['-c']) } catch { n.push('Run "brew install switchaudio-osx" to change the audio output.') }
      return n
    },
    dispose() {}
  }
}
