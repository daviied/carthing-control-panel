import { Action, COLORS, Config, MAX_PAGES, PAIRS, Page, Rule, SLOTS, Tile } from './types'

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.slice(0, max) : '')
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T => (list.includes(v as T) ? (v as T) : list[0])
const int = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def

const MEDIA = ['playpause', 'next', 'prev', 'stop'] as const

export function cleanAction(a: any): Action | null {
  const target = str(a?.target, 200) || 'master'
  switch (a?.type) {
    case 'hotkey': return { type: 'hotkey', keys: str(a.keys, 100) }
    case 'text': return { type: 'text', text: str(a.text) }
    case 'open': return { type: 'open', target: str(a.target) }
    case 'launch': return { type: 'launch', target: str(a.target), name: str(a.name, 200), ...(typeof a.args === 'string' && a.args.trim() ? { args: str(a.args) } : {}) }
    case 'command': return { type: 'command', command: str(a.command, 8000) }
    case 'media': return { type: 'media', cmd: oneOf(a.cmd, MEDIA) }
    case 'mute': return { type: 'mute', target }
    case 'level': return { type: 'level', target, mode: oneOf(a.mode, ['set', 'up', 'down'] as const), value: int(a.value, 0, 100, 10) }
    case 'system': return { type: 'system', cmd: oneOf(a.cmd, ['lock', 'sleep', 'screenshot'] as const) }
    case 'output': return { type: 'output', device: str(a.device, 500) || 'next' }
    case 'setvar': return { type: 'setvar', name: varName(a.name), mode: oneOf(a.mode, ['set', 'add', 'toggle'] as const), value: str(a.value, 200) }
    case 'delay': return { type: 'delay', ms: int(a.ms, 0, 30000, 200) }
    case 'dial': return { type: 'dial', target }
    case 'page': return { type: 'page', page: str(a.page, 40) || 'next' }
    case 'macro': return { type: 'macro', macro: str(a.macro, 40), mode: oneOf(a.mode, ['times', 'loop'] as const), times: int(a.times, 1, 1000, 1) }
    case 'stopmacros': return { type: 'stopmacros' }
    case 'music': return { type: 'music' }
    case 'claude': return { type: 'claude', chat: str(a.chat, 40) }
    case 'build': return { type: 'build', repo: str(a.repo, 150), view: oneOf(a.view, ['progress', 'page', 'builds'] as const) }
    case 'unifi': {
      const item = str(a.item, 100).replace(/[^\w:./-]/g, '')
      const own = item.startsWith('device/') ? (['restart'] as const) : item.startsWith('port/') ? (['toggle', 'on', 'off', 'cycle'] as const) : (['toggle', 'on', 'off'] as const)
      const speed = (v: unknown): number => { const n = Math.round(Number(v) * 1000) / 1000; return n > 0 && n <= 100000 ? n : 0 }
      if (a.op === 'limit' && item.startsWith('rule/qos/')) return { type: 'unifi', item, op: 'limit', down: speed(a.down), up: speed(a.up) }
      return { type: 'unifi', item, op: oneOf<Extract<Action, { type: 'unifi' }>['op']>(a.op, own) }
    }
    case 'camera': return { type: 'camera', camera: str(a.camera, 64) }
    default: return null
  }
}
const varName = (v: unknown): string => str(v, 60).replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 30)
const actions = (v: unknown, max = 50): Action[] => (Array.isArray(v) ? v : []).slice(0, max).map(cleanAction).filter(Boolean) as Action[]
const color = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : null)

type Behavior = Pick<Tile, 'show' | 'steps' | 'hold' | 'rules'>
const appVar = (kind: 'volume' | 'muted', t: string): string => (t === 'master' ? kind : t === 'mic' ? 'mic_' + kind : `${kind}:${t.replace(/^app:/, '')}`)

/** A simple function to display, actions, and rules. The editor uses it for presets, and it converts version 1 buttons. */
export function preset(a: any): Behavior | null {
  const b: Behavior = { show: '', steps: [[]], hold: [], rules: [] }
  switch (a?.type) {
    case 'macro': if (Array.isArray(a.steps)) { b.steps = [actions(a.steps)]; return b } break // version 1
    case 'volume': { const target = str(a.target, 200) || 'master'; b.show = appVar('volume', target); b.steps = [[{ type: 'dial', target }]]; return b }
    case 'monitor': { const m = oneOf(a.metric, ['cpu', 'ram', 'gpu', 'temp', 'net', 'clock'] as const); b.show = m === 'clock' ? 'time' : m; return b }
    case 'stock': {
      const s = str(a.symbol, 20).toUpperCase() || 'AAPL'
      b.show = `stock:${s}`
      b.steps = [[{ type: 'open', target: `https://finance.yahoo.com/quote/${s}` }]]
      b.rules = [{ name: `stock_change:${s}`, op: 'above', value: '0', color: COLORS[4] }, { name: `stock_change:${s}`, op: 'below', value: '0', color: COLORS[1] }]
      return b
    }
    case 'build': {
      const n = str(a.repo, 150), name = `build:${n}`, progress = a.view === 'progress'
      b.show = name
      b.steps = [[{ type: 'build', repo: n, view: progress ? 'progress' : 'page' }]]
      b.hold = [{ type: 'build', repo: n, view: progress ? 'page' : 'builds' }]
      b.rules = [{ name, op: 'is', value: 'Passed', color: COLORS[4] }, { name, op: 'is', value: 'Failed', color: COLORS[1], fill: true }, { name, op: 'is', value: 'Running', color: COLORS[2] }, { name, op: 'is', value: 'Waiting', color: COLORS[2] }]
      return b
    }
    case 'unifi': {
      // Internet, latency, and so on have no function. They only show.
      const item = str(a.item, 100), name = `unifi:${item}`, one = cleanAction(a)!
      b.show = name
      if (!item || item.includes('/')) b.steps = [[one]]
      if (item.startsWith('port/')) b.hold = [{ type: 'unifi', item, op: 'cycle' }]
      b.rules = [['On', 4], ['Online', 4], ['Off', 1], ['Offline', 1], ['Blocked', 1], ['Restarting', 2]].map(([value, c]) => ({ name, op: 'is', value: String(value), color: COLORS[+c] }))
      return b
    }
    case 'nowplaying': b.show = 'song'; b.steps = [[{ type: 'music' }]]; return b
  }
  const one = cleanAction(a)
  if (!one) return null
  b.steps = [[one]]
  if (one.type === 'mute') b.rules = [{ name: appVar('muted', one.target), op: 'is', value: 'yes', fill: true }]
  if (one.type === 'output' && one.device !== 'next') b.rules = [{ name: 'output_id', op: 'is', value: one.device, fill: true }]
  return b
}

const cleanRule = (r: any): Rule | null => {
  const name = str(r?.name, 200)
  const c = color(r?.color)
  return name ? {
    name, op: oneOf(r.op, ['is', 'not', 'above', 'below', 'has'] as const), value: str(r.value, 500), ...(c ? { color: c } : {}),
    ...(typeof r.fill === 'boolean' ? { fill: r.fill } : {}), ...(typeof r.label === 'string' ? { label: str(r.label, 200) } : {}), ...(r.icon ? { icon: str(r.icon, 40) } : {})
  } : null
}

function cleanBehavior(t: any): Behavior | null {
  if (!Array.isArray(t?.steps)) return preset(t?.action)
  const steps = t.steps.slice(0, 10).map((s: unknown) => actions(s)) as Action[][]
  return { show: str(t.show, 200), steps: steps.length ? steps : [[]], hold: actions(t.hold), rules: (Array.isArray(t.rules) ? t.rules : []).slice(0, 20).map(cleanRule).filter(Boolean) as Rule[] }
}

/** Accepts anything and returns a valid config. Throws when the input is not a config. */
export function cleanConfig(raw: any): Config {
  if (!raw || !Array.isArray(raw.pages) || raw.pages.length === 0) throw new Error('This is not a Control Panel config')
  const ids = new Set<string>()
  const uid = (v: unknown): string => {
    let id = str(v, 40)
    while (!id || ids.has(id)) id = Math.random().toString(36).slice(2, 10)
    ids.add(id)
    return id
  }
  const pages: Page[] = raw.pages.slice(0, MAX_PAGES).map((p: any, i: number) => {
    const used = new Set<number>()
    const tiles: Tile[] = []
    for (const t of Array.isArray(p?.tiles) ? p.tiles : []) {
      const behavior = cleanBehavior(t)
      const slot = int(t?.slot, -1, SLOTS, -1)
      if (!behavior || slot < 0 || slot >= SLOTS || used.has(slot)) continue
      used.add(slot)
      tiles.push({
        id: uid(t.id), slot, label: str(t.label, 200), icon: str(t.icon, 40) || 'square',
        color: color(t.color) || COLORS[0],
        ...(t.fill ? { fill: true } : {}), ...(t.big ? { big: true } : {}), ...(t.confirm ? { confirm: true } : {}),
        ...(typeof t.image === 'string' && t.image.length < 80000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(t.image) ? { image: t.image } : {}),
        ...(behavior.show === 'result' ? { command: str(t.command, 8000), every: int(t.every, 1, 3600, 10) } : {}), ...behavior
      })
    }
    return { id: uid(p?.id), name: str(p?.name, 20) || `Page ${i + 1}`, kind: oneOf(p?.kind, ['grid', 'mixer', 'cameras', 'projects', 'qos'] as const), ...(PAIRS.includes(p?.keys) ? { keys: p.keys } : {}), tiles }
  })
  // Each page has its own button, or its own pair of buttons. There are only four buttons.
  const pairs = new Set<string>()
  for (const p of pages) if (p.keys) { if (pairs.has(p.keys)) delete p.keys; else pairs.add(p.keys) }
  if (pages.every((p) => p.keys)) { pairs.delete(pages[0].keys!); delete pages[0].keys }
  for (const p of pages.filter((x) => !x.keys).slice(4)) { p.keys = PAIRS.find((k) => !pairs.has(k))!; pairs.add(p.keys) }
  const names = new Set<string>()
  const macros = (Array.isArray(raw.macros) ? raw.macros : []).slice(0, 50).map((m: any, i: number) => {
    // Rules use the name, so each name must be different.
    const base = str(m?.name, 40).trim() || `Macro ${i + 1}`
    let name = base
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} ${n}`
    names.add(name.toLowerCase())
    return { id: uid(m?.id), name, actions: actions(m?.actions, 500) }
  })
  return { version: 2, macros, dialStep: int(raw.dialStep, 1, 10, 2), pages }
}

const [white, red, amber, , green, cyan, blue, violet] = COLORS
const t = (slot: number, label: string, icon: string, color: string, action: object, confirm = false): any =>
  ({ slot, label, icon, color, action, confirm })

export const defaultConfig = (): Config => cleanConfig({
  dialStep: 2,
  pages: [
    { name: 'Main', kind: 'grid', tiles: [
      t(0, 'Previous', 'skip-back', white, { type: 'media', cmd: 'prev' }),
      t(1, 'Play / pause', 'play', green, { type: 'media', cmd: 'playpause' }),
      t(2, 'Next', 'skip-forward', white, { type: 'media', cmd: 'next' }),
      t(3, 'Now playing', 'music', violet, { type: 'nowplaying' }),
      t(4, 'Volume', 'volume-2', blue, { type: 'volume', target: 'master' }),
      t(5, 'Mute', 'volume-x', red, { type: 'mute', target: 'master' }),
      t(6, 'Mic mute', 'mic-off', red, { type: 'mute', target: 'mic' }),
      t(7, 'Next output', 'headphones', cyan, { type: 'output', device: 'next' }),
      t(8, 'Screenshot', 'camera', white, { type: 'system', cmd: 'screenshot' }),
      t(9, 'Lock', 'lock', amber, { type: 'system', cmd: 'lock' }),
      t(10, 'Sleep', 'moon', amber, { type: 'system', cmd: 'sleep' }, true),
      t(11, 'Clock', 'clock', white, { type: 'monitor', metric: 'clock' })
    ] },
    { name: 'Apps', kind: 'grid', tiles: [
      t(0, 'YouTube', 'tv', red, { type: 'open', target: 'https://www.youtube.com' }),
      t(1, 'GitHub', 'git-branch', white, { type: 'open', target: 'https://github.com' }),
      t(2, 'Copy', 'copy', blue, { type: 'hotkey', keys: 'mod+c' }),
      t(3, 'Paste', 'clipboard', blue, { type: 'hotkey', keys: 'mod+v' })
    ] },
    { name: 'Mixer', kind: 'mixer', tiles: [] },
    { name: 'System', kind: 'grid', tiles: [
      t(0, 'CPU', 'cpu', green, { type: 'monitor', metric: 'cpu' }),
      t(1, 'Memory', 'memory-stick', blue, { type: 'monitor', metric: 'ram' }),
      t(2, 'GPU', 'gpu', violet, { type: 'monitor', metric: 'gpu' }),
      t(3, 'CPU temp', 'thermometer', amber, { type: 'monitor', metric: 'temp' }),
      t(4, 'Network', 'network', cyan, { type: 'monitor', metric: 'net' })
    ] }
  ]
})
