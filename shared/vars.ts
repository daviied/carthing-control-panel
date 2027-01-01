import { Level, levelOf, PanelState, Rule, Song, targetName, Tile } from './types'

/** Live values. A button can show them, use them in its text as $(name), and compare them in rules. */
export const VARS: [string, string][] = [
  ['cpu', 'CPU load'], ['ram', 'Memory use'], ['gpu', 'GPU load'], ['temp', 'CPU temperature'],
  ['net', 'Network, both directions'], ['down', 'Download speed'], ['up', 'Upload speed'],
  ['time', 'Time'], ['hour', 'Hour (0 to 23)'], ['date', 'Date'], ['day', 'Day of the week'],
  ['title', 'Song title'], ['artist', 'Artist'], ['album', 'Album'], ['playing', 'Music plays (yes / no)'],
  ['volume', 'Main volume'], ['muted', 'Main volume is muted (yes / no)'],
  ['mic_volume', 'Microphone volume'], ['mic_muted', 'Microphone is muted (yes / no)'],
  ['unifi:internet', 'UniFi: Internet (Online / Offline)'], ['unifi:latency', 'UniFi: Internet latency'], ['unifi:down', 'UniFi: Internet download speed'], ['unifi:up', 'UniFi: Internet upload speed'], ['unifi:clients', 'UniFi: number of clients'],
  ['output', 'Audio output'], ['step', 'Step of this button'], ['result', 'Command output of this button']
]

export interface Ctx { state: PanelState; song: Song | null; tile?: string }

const rate = (v: number | null): string | null => {
  if (v === null) return null
  const m = (v * 8) / 1e6
  return m >= 100 ? `${Math.round(m)} Mb/s` : m >= 1 ? `${m.toFixed(1)} Mb/s` : `${Math.round(m * 1000)} kb/s`
}
const two = (n: number): string => ('0' + n).slice(-2)
const yes = (b: boolean): string => (b ? 'yes' : 'no')
/** "volume" and "volume:Firefox" to an audio target */
const targetOf = (name: string): string | null => {
  const m = /^(?:volume|muted):(.+)$/i.exec(name)
  return m ? 'app:' + m[1] : name === 'volume' || name === 'muted' ? 'master' : name === 'mic_volume' || name === 'mic_muted' ? 'mic' : null
}
const varLevel = (name: string, c: Ctx): Level | null => { const t = targetOf(name); return t ? levelOf(c.state.audio, t) : null }

/** null = the value is not available */
export function readVar(name: string, c: Ctx): string | number | null {
  const { sys, audio } = c.state, s = c.song, d = new Date()
  if (targetOf(name)) { const l = varLevel(name, c); return l && (/muted/i.test(name) ? yes(l.muted) : l.volume) }
  const stock = /^stock(_change)?:(.+)$/.exec(name)
  if (stock) {
    const q = (c.state.stocks || {})[stock[2].toUpperCase()]
    if (!q) return null
    return stock[1] ? (q.change === null ? null : Number(q.change.toFixed(2))) : q.price.toFixed(q.price < 1 ? 4 : 2)
  }
  const build = /^build(_title)?:(.+)$/.exec(name)
  const own = /^(project|chat):([1-6])$/.exec(name)
  if (own) { const p = (c.state.projects || [])[+own[2] - 1]; return p ? (own[1] === 'chat' ? p.chat : p.name) || null : null }
  if (build) { const auto = /^auto([1-6])$/.exec(build[2]), b = (c.state.builds || {})[auto ? (c.state.projects || [])[+auto[1] - 1]?.repo || '' : build[2]]; return b ? (build[1] ? b.title : b.status) : null }
  if (/^unifi:/.test(name)) return (c.state.unifi || {})[name.slice(6)] ?? null
  if (/^macro:/.test(name)) return yes(c.state.loops.indexOf(name.slice(6)) >= 0)
  if (/^my:/.test(name)) { const v = c.state.vars[name.slice(3)]; return v === undefined ? null : v }
  switch (name) {
    case 'cpu': case 'ram': case 'gpu': case 'temp': return sys[name]
    case 'down': return rate(sys.rx)
    case 'up': return rate(sys.tx)
    case 'net': return `↓ ${rate(sys.rx) || '–'}\n↑ ${rate(sys.tx) || '–'}`
    case 'time': return `${d.getHours()}:${two(d.getMinutes())}`
    case 'hour': return d.getHours()
    case 'date': return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
    case 'day': return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]
    case 'title': case 'artist': case 'album': return s ? s[name] : null
    case 'playing': return yes(!!s && s.playing)
    case 'output': { const o = audio.outputs.find((x) => x.active); return o ? o.name : null }
    case 'output_id': { const o = audio.outputs.find((x) => x.active); return o ? o.id : null }
    case 'step': return (c.state.steps[c.tile || ''] || 0) + 1
    case 'result': { const r = c.state.results[c.tile || '']; return r === undefined ? null : r }
    default: return null
  }
}

const UNITS: Record<string, string> = { cpu: '%', ram: '%', gpu: '%', temp: '°' }
const isPercent = (n: string): boolean => /^(cpu|ram|gpu|temp|volume|mic_volume)$|^volume:/i.test(n)

const withUnit = (name: string, v: string | number): string =>
  /^stock_change:/.test(name) ? `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%` : name === 'unifi:latency' ? `${v} ms` : `${v}${UNITS[name] || ''}`

export const expand = (text: string, c: Ctx): string => text.replace(/\$\(([^()]{1,120})\)/g, (_, n) => {
  const v = readVar(n.trim(), c)
  return v === null ? '–' : withUnit(n.trim(), v)
})

export function matches(r: Rule, c: Ctx): boolean {
  const v = readVar(r.name, c)
  const a = v === null ? '' : String(v).trim().toLowerCase(), b = r.value.trim().toLowerCase()
  const x = parseFloat(a), y = parseFloat(b), num = a !== '' && b !== '' && !isNaN(+a) && !isNaN(+b)
  switch (r.op) {
    case 'is': return num ? x === y : a === b
    case 'not': return num ? x !== y : a !== b
    case 'above': return num && x > y
    case 'below': return num && x < y
    case 'has': return b !== '' && a.indexOf(b) >= 0
  }
}

export interface View {
  label: string
  icon: string
  image?: string
  color: string
  fill: boolean
  /** Large value next to the icon */
  value: string | null
  /** 0 to 1, or null for no bar */
  bar: number | null
  off: boolean
  /** A small chart, as SVG points in a box of 100 x 100 */
  chart?: string
}

const chart = (line?: number[]): string | undefined => {
  if (!line || line.length < 2) return undefined
  const min = Math.min(...line), size = Math.max(...line) - min || 1
  return line.map((v, i) => `${((i / (line.length - 1)) * 100).toFixed(1)},${(96 - ((v - min) / size) * 92).toFixed(1)}`).join(' ')
}

/** How a button looks now. The Car Thing and the editor both use this. */
export function view(t: Tile, ctx: Ctx): View {
  const c = { ...ctx, tile: t.id }
  const v: View = { label: t.label, icon: t.icon, image: t.image, color: t.color, fill: !!t.fill, value: null, bar: null, off: false }
  for (const r of t.rules) {
    if (!matches(r, c)) continue
    if (r.color) v.color = r.color
    if (r.fill !== undefined) v.fill = r.fill
    if (r.label !== undefined) v.label = r.label
    if (r.icon) { v.icon = r.icon; v.image = undefined }
  }
  if (t.show === 'song') {
    if (c.song && v.label.indexOf('$(') < 0) v.label = `${c.song.title}${c.song.artist ? ' · ' + c.song.artist : ''}`
  } else if (t.show) {
    const x = readVar(t.show, c)
    const l = varLevel(t.show, c)
    const muted = !!l && l.muted && /volume/i.test(t.show)
    v.value = muted ? 'Mute' : x === null ? '–' : withUnit(t.show, x)
    if (/^stock/.test(t.show)) v.chart = chart((c.state.stocks || {})[t.show.split(':')[1]?.toUpperCase()]?.line)
    if (isPercent(t.show)) v.bar = muted || x === null ? 0 : Math.max(0, Math.min(1, Number(x) / 100))
    v.off = !!targetOf(t.show) && !l
  } else {
    const a = t.steps[0] && t.steps[0][0]
    v.off = !!a && (a.type === 'mute' || a.type === 'level') && !levelOf(c.state.audio, a.target)
  }
  const first = t.steps[0] && t.steps[0][0], auto = first && (first.type === 'claude' ? first.chat : first.type === 'build' ? first.repo : '').match(/^auto([1-6])$/)
  if (auto) { const p = (c.state.projects || [])[+auto[1] - 1]; v.off = !p || !(first!.type === 'claude' ? p.chat : p.repo) }
  v.label = expand(v.label, c)
  return v
}

/** All names for the lists in the editor */
export const varList = (state: PanelState): [string, string][] => [
  ...VARS, ...state.audio.apps.flatMap((a): [string, string][] => [[`volume:${a.name}`, `Volume of ${targetName(a.name)}`], [`muted:${a.name}`, `${a.name} is muted (yes / no)`]])
]
