import { readFile, readdir } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { AudioState, Level } from '../../shared/types'
import { KEYS, Mod, parseCombo } from '../../shared/keys'
import { Backend } from './types'
import { env, nvidiaGpu, osRam, pct, run, shell } from './run'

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
const X_MOD: Record<Mod, string> = { ctrl: 'ctrl', alt: 'alt', shift: 'shift', meta: 'super' }
const EV_MOD: Record<Mod, number> = { ctrl: 29, alt: 56, shift: 42, meta: 125 }
const WT_MOD: Record<Mod, string> = { ctrl: 'ctrl', alt: 'alt', shift: 'shift', meta: 'logo' }
const typer = (): 'ydotool' | 'wtype' | 'xdotool' => {
  const order = wayland() ? (['ydotool', 'wtype', 'xdotool'] as const) : (['xdotool', 'ydotool'] as const)
  const tool = order.find(has)
  if (!tool) throw new Error(`Install ${wayland() ? 'ydotool' : 'xdotool'} to send keys`)
  return tool
}

async function eachInput(target: string, fn: (index: string) => Promise<unknown>): Promise<void> {
  const name = target.slice(4).toLowerCase()
  const inputs = (await list('sink-inputs')).filter((i) => appName(i).toLowerCase() === name)
  if (!inputs.length) throw new Error(`${target.slice(4)} does not play audio`)
  await Promise.all(inputs.map((i) => fn(String(i.index))))
}

export function linux(): Backend {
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
      await run('playerctl', [{ playpause: 'play-pause', next: 'next', prev: 'previous', stop: 'stop' }[cmd]])
    },
    async hotkey(combo) {
      const { mods, key } = parseCombo(combo, false)
      const tool = typer()
      if (tool === 'xdotool') {
        await run('xdotool', ['key', '--clearmodifiers', [...mods.map((m) => X_MOD[m]), ...(key ? [KEYS[key][3]] : [])].join('+')])
      } else if (tool === 'ydotool') {
        const codes = [...mods.map((m) => EV_MOD[m]), ...(key ? [KEYS[key][2]] : [])]
        await run('ydotool', ['key', ...codes.map((c) => `${c}:1`), ...codes.reverse().map((c) => `${c}:0`)])
      } else {
        await run('wtype', [...mods.flatMap((m) => ['-M', WT_MOD[m]]), ...(key ? ['-k', KEYS[key][3]] : []), ...mods.flatMap((m) => ['-m', WT_MOD[m]])])
      }
    },
    async text(text) {
      const tool = typer()
      await run(tool, tool === 'wtype' ? ['--', text] : ['type', '--', text], 30000)
    },
    open: (target) => new Promise((resolve, reject) => {
      // A program name runs directly. A URL, file, or folder opens in its default app.
      const program = /^[\w.+-]+$/.test(target) && has(target)
      const child = spawn(program ? target : 'xdg-open', program ? [] : [target], { detached: true, stdio: 'ignore', env: env() })
      child.on('error', () => reject(new Error('xdg-open is not installed')))
      const timer = setTimeout(resolve, 1000)
      child.on('exit', (c) => { clearTimeout(timer); c ? reject(new Error(`Cannot open ${target}`)) : resolve() })
      child.unref()
    }),
    command: shell,
    async lock() { await run('loginctl', ['lock-session']) },
    async sleep() { await run('systemctl', ['suspend']) },
    async screenshot() {
      const file = `${process.env.HOME}/Pictures/Screenshot-${Date.now()}.png`
      const tools: [string, string[]][] = [
        ['spectacle', ['-b', '-n', '-f', '-o', file]], ['gnome-screenshot', ['-f', file]], ...(wayland() ? [['grim', [file]] as [string, string[]]] : [['scrot', [file]] as [string, string[]]])
      ]
      for (const [cmd, args] of tools) if (has(cmd)) { await run('mkdir', ['-p', `${process.env.HOME}/Pictures`]); await run(cmd, args); return }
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
      if (!has('pactl')) n.push('Install pulseaudio-utils for volume control.')
      if (!has('playerctl')) n.push('Install playerctl for media buttons.')
      try { typer() } catch (e) { n.push(`${(e as Error).message}.`) }
      return n
    },
    dispose() {}
  }
}
