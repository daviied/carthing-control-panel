import { readFile, readdir } from 'node:fs/promises'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { AudioState, Level } from '../../shared/types'
import { KEYS, Mod, parseCombo } from '../../shared/keys'
import { Backend } from './types'
import { Helper } from './helper'
import { desktopPrograms, findIcon } from './linux-programs'
import { textChords, UINPUT_PY } from './linux-keys'
import { env, nvidiaGpu, osRam, pct, run, shell, userEnv } from './run'

const pactl = (...args: string[]): Promise<string> => run('pactl', args)
const list = async (kind: string): Promise<any[]> => JSON.parse((await pactl('-f', 'json', 'list', kind)) || '[]')

const level = (o: any): Level => {
  const ch = Object.values(o.volume || {}) as any[]
  return { volume: ch.length ? pct(parseInt(ch[0].value_percent, 10)) : 0, muted: !!o.mute }
}
const appName = (i: any): string =>
  i.properties?.['application.name'] || i.properties?.['application.process.binary'] || i.properties?.['media.name'] || 'Unknown'

const has = (cmd: string): boolean => (env().PATH || '').split(':').some((d) => existsSync(`${d}/${cmd}`))
const wayland = (): boolean => !!process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland'
const uinputReady = (): boolean => {
  try { accessSync('/dev/uinput', constants.W_OK); return has('python3') } catch { return false }
}
const X_MOD: Record<Mod, string> = { ctrl: 'ctrl', alt: 'alt', shift: 'shift', meta: 'super' }
const EV_MOD: Record<Mod, number> = { ctrl: 29, alt: 56, shift: 42, meta: 125 }
const WT_MOD: Record<Mod, string> = { ctrl: 'ctrl', alt: 'alt', shift: 'shift', meta: 'logo' }
const typer = (): 'uinput' | 'wtype' | 'xdotool' => {
  const usable = { uinput: uinputReady, wtype: () => wayland() && has('wtype'), xdotool: () => has('xdotool') && (!wayland() || !uinputReady()) }
  const order = wayland() ? (['uinput', 'wtype', 'xdotool'] as const) : (['xdotool', 'uinput'] as const)
  const tool = order.find((t) => usable[t]())
  if (!tool) throw new Error('This computer cannot send keys yet. Restart the computer, or install the Control Panel .deb package.')
  return tool
}

async function eachInput(target: string, fn: (index: string) => Promise<unknown>): Promise<void> {
  const name = target.slice(4).toLowerCase()
  const inputs = (await list('sink-inputs')).filter((i) => appName(i).toLowerCase() === name)
  if (!inputs.length) throw new Error(`${target.slice(4)} does not play audio`)
  await Promise.all(inputs.map((i) => fn(String(i.index))))
}

const SONG_FIELDS = ['playerInstance', 'status', 'title', 'artist', 'album', 'position', 'mpris:length', 'mpris:artUrl']

export function linux(): Backend {
  let player = '' // the instance that nowPlaying() found
  const only = (): string[] => (player ? ['-p', player] : [])
  const keyboard = new Helper('python3', ['-I', '-u', '-c', UINPUT_PY], 'The key helper')
  return {
    async audio(): Promise<AudioState> {
      const [sinks, sources, inputs, defSink, defSource] = await Promise.all([
        list('sinks'), list('sources'), list('sink-inputs'),
        pactl('get-default-sink').catch(() => ''), pactl('get-default-source').catch(() => '')
      ])
      const sink = sinks.find((s) => s.name === defSink.trim())
      const source = sources.find((s) => s.name === defSource.trim())
      const apps = new Map<string, Level & { name: string }>()
      for (const i of inputs) if (!apps.has(appName(i))) apps.set(appName(i), { name: appName(i), ...level(i) })
      return {
        master: sink ? level(sink) : null,
        mic: source ? level(source) : null,
        apps: [...apps.values()],
        outputs: sinks.map((s) => ({ id: s.name, name: s.description || s.name, active: s === sink }))
      }
    },
    async setVolume(target, v) {
      if (target === 'master') await pactl('set-sink-volume', '@DEFAULT_SINK@', `${v}%`)
      else if (target === 'mic') await pactl('set-source-volume', '@DEFAULT_SOURCE@', `${v}%`)
      else await eachInput(target, (i) => pactl('set-sink-input-volume', i, `${v}%`))
    },
    async setMute(target, muted) {
      const m = muted ? '1' : '0'
      if (target === 'master') await pactl('set-sink-mute', '@DEFAULT_SINK@', m)
      else if (target === 'mic') await pactl('set-source-mute', '@DEFAULT_SOURCE@', m)
      else await eachInput(target, (i) => pactl('set-sink-input-mute', i, m))
    },
    async setOutput(id) {
      await pactl('set-default-sink', id)
      // PulseAudio does not move the streams that already play.
      for (const i of await list('sink-inputs')) await pactl('move-sink-input', String(i.index), id).catch(() => {})
    },
    async media(cmd) {
      await run('playerctl', [...only(), { playpause: 'play-pause', next: 'next', prev: 'previous', stop: 'stop' }[cmd]])
    },
    async nowPlaying() {
      const out = await run('playerctl', ['-a', 'metadata', '--format', SONG_FIELDS.map((f) => `{{${f}}}`).join('\x1f') + '\x1e'], 3000).catch(() => '')
      const songs = out.split('\x1e').map((r) => r.replace(/^\n/, '').split('\x1f')).filter((f) => f.length === SONG_FIELDS.length)
      // The player that plays wins. Else keep the last one, so that pause does not change the player.
      const f = songs.find((s) => s[1] === 'Playing') || songs.find((s) => s[0] === player) || songs[0]
      player = f ? f[0] : ''
      if (!f || f[1] === 'Stopped' || !f[2]) return null
      const sec = (v: string): number | null => (/^\d+$/.test(v) ? Math.round(+v / 1e6) : null)
      return { title: f[2], artist: f[3], album: f[4], playing: f[1] === 'Playing', position: sec(f[5]), duration: sec(f[6]) || null, artUrl: f[7] }
    },
    async seek(seconds) { await run('playerctl', [...only(), 'position', String(Math.round(seconds))]) },
    async hotkey(combo) {
      const { mods, key } = parseCombo(combo, false)
      const tool = typer()
      if (tool === 'xdotool') {
        await run('xdotool', ['key', '--clearmodifiers', [...mods.map((m) => X_MOD[m]), ...(key ? [KEYS[key][3]] : [])].join('+')])
      } else if (tool === 'uinput') {
        await keyboard.call('keys', { chords: [[...mods.map((m) => EV_MOD[m]), ...(key ? [KEYS[key][2]] : [])]] })
      } else {
        await run('wtype', [...mods.flatMap((m) => ['-M', WT_MOD[m]]), ...(key ? ['-k', KEYS[key][3]] : []), ...mods.flatMap((m) => ['-m', WT_MOD[m]])])
      }
    },
    async text(text) {
      const tool = typer()
      if (tool === 'uinput') return void (await keyboard.call('keys', { chords: textChords(text) }))
      await run(tool, tool === 'wtype' ? ['--', text] : ['type', '--', text], 30000)
    },
    open: (target) => new Promise((resolve, reject) => {
      // A .desktop file or a program name starts a program. A URL, file, or folder opens in its default app.
      const desktop = /^\/.*\.desktop$/.test(target)
      if (desktop && !existsSync(target)) return reject(new Error('This program is not installed now'))
      const path = target.replace(/^~(?=\/|$)/, process.env.HOME || '~')
      const [cmd, args] = desktop ? ['gio', ['launch', target]] : /^[\w.+-]+$/.test(target) && has(target) ? [target, []] : ['xdg-open', [path]]
      const child = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', env: userEnv() })
      child.on('error', () => reject(new Error(`${cmd} is not installed`)))
      const timer = setTimeout(resolve, 1000)
      child.on('exit', (c) => { clearTimeout(timer); c ? reject(new Error(`Cannot open ${target}`)) : resolve() })
      child.unref()
    }),
    programs: async () => (await desktopPrograms()).map(({ name, target }) => ({ name, target })),
    async programIcon(target) {
      const p = (await desktopPrograms()).find((x) => x.target === target)
      return p ? findIcon(p.icon) : null
    },
    command: shell,
    async lock() { await run('loginctl', ['lock-session']) },
    async sleep() { await run('systemctl', ['suspend']) },
    async screenshot() {
      const file = `${process.env.HOME}/Pictures/Screenshot-${Date.now()}.png`
      const tools: [string, string[]][] = [
        ['spectacle', ['-b', '-n', '-f', '-o', file]], ['gnome-screenshot', ['-f', file]], ...(wayland() ? [['grim', [file]] as [string, string[]]] : [['scrot', [file]] as [string, string[]]])
      ]
      await run('mkdir', ['-p', `${process.env.HOME}/Pictures`])
      for (const [cmd, args] of tools) {
        if (!has(cmd)) continue
        try { await run(cmd, args); if (existsSync(file)) return } catch { /* try the next tool */ }
      }
      await run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.portal.Desktop', '--object-path', '/org/freedesktop/portal/desktop',
        '--method', 'org.freedesktop.portal.Screenshot.Screenshot', '', '{}'])
    },
    async gpu() {
      try { return await nvidiaGpu() } catch { /* not NVIDIA */ }
      for (const c of await readdir('/sys/class/drm').catch(() => [] as string[])) {
        const v = await readFile(`/sys/class/drm/${c}/device/gpu_busy_percent`, 'utf8').catch(() => null)
        if (v) return pct(+v)
      }
      return null
    },
    async temp() {
      const base = '/sys/class/hwmon'
      for (const h of await readdir(base).catch(() => [] as string[])) {
        const name = (await readFile(`${base}/${h}/name`, 'utf8').catch(() => '')).trim()
        if (!['coretemp', 'k10temp', 'zenpower', 'cpu_thermal'].includes(name)) continue
        const v = await readFile(`${base}/${h}/temp1_input`, 'utf8').catch(() => null)
        if (v) return Math.round(+v / 1000)
      }
      return null
    },
    async net() {
      const rows = (await readFile('/proc/net/dev', 'utf8')).split('\n').slice(2)
      let rx = 0, tx = 0
      const physical = new Set(readdirSync('/sys/class/net').filter((n) => existsSync(`/sys/class/net/${n}/device`)))
      for (const r of rows) {
        const m = r.trim().split(/[:\s]+/)
        if (!m[0] || m[0] === 'lo' || (physical.size && !physical.has(m[0]))) continue
        rx += +m[1]; tx += +m[9]
      }
      return { rx, tx }
    },
    ram: osRam,
    async notes() {
      const n: string[] = []
      if (!has('pactl')) n.push('Volume control needs pulseaudio-utils. Install the Control Panel .deb package.')
      if (!has('playerctl')) n.push('Media buttons need playerctl. Install the Control Panel .deb package.')
      try { typer() } catch (e) { n.push((e as Error).message) }
      return n
    },
    dispose() { keyboard.dispose() }
  }
}
