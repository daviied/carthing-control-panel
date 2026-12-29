import { Action, COLORS, Config, MAX_PAGES, Page, SLOTS, Step, Tile } from './types'

const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.slice(0, max) : '')
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T => (list.includes(v as T) ? (v as T) : list[0])
const int = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def

const MEDIA = ['playpause', 'next', 'prev', 'stop'] as const

function cleanStep(s: any): Step | null {
  switch (s?.type) {
    case 'hotkey': return { type: 'hotkey', keys: str(s.keys, 100) }
    case 'text': return { type: 'text', text: str(s.text) }
    case 'open': return { type: 'open', target: str(s.target) }
    case 'launch': return { type: 'launch', target: str(s.target), name: str(s.name, 200), ...(typeof s.args === 'string' && s.args.trim() ? { args: str(s.args) } : {}) }
    case 'command': return { type: 'command', command: str(s.command, 8000) }
    case 'media': return { type: 'media', cmd: oneOf(s.cmd, MEDIA) }
    case 'delay': return { type: 'delay', ms: int(s.ms, 0, 30000, 200) }
    default: return null
  }
}

export function cleanAction(a: any): Action | null {
  switch (a?.type) {
    case 'macro': return { type: 'macro', steps: (Array.isArray(a.steps) ? a.steps : []).slice(0, 50).map(cleanStep).filter(Boolean) as Step[] }
    case 'volume': return { type: 'volume', target: str(a.target, 200) || 'master' }
    case 'mute': return { type: 'mute', target: str(a.target, 200) || 'master' }
    case 'system': return { type: 'system', cmd: oneOf(a.cmd, ['lock', 'sleep', 'screenshot'] as const) }
    case 'output': return { type: 'output', device: str(a.device, 500) || 'next' }
    case 'monitor': return { type: 'monitor', metric: oneOf(a.metric, ['cpu', 'ram', 'gpu', 'temp', 'net', 'clock'] as const) }
    case 'nowplaying': return { type: 'nowplaying' }
    case 'delay': return null
    default: return cleanStep(a) as Action | null
  }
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
      const action = cleanAction(t?.action)
      const slot = int(t?.slot, -1, SLOTS, -1)
      if (!action || slot < 0 || slot >= SLOTS || used.has(slot)) continue
      used.add(slot)
      tiles.push({
        id: uid(t.id), slot, label: str(t.label, 60), icon: str(t.icon, 40) || 'square',
        color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : COLORS[0], ...(t.confirm ? { confirm: true } : {}),
        ...(typeof t.image === 'string' && t.image.length < 80000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(t.image) ? { image: t.image } : {}), action
      })
    }
    return { id: uid(p?.id), name: str(p?.name, 20) || `Page ${i + 1}`, kind: p?.kind === 'mixer' ? 'mixer' : 'grid', tiles }
  })
  return { version: 1, dialStep: int(raw.dialStep, 1, 10, 2), pages }
}

const [white, red, amber, , green, cyan, blue, violet] = COLORS
const t = (slot: number, label: string, icon: string, color: string, action: Action, confirm = false): any =>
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
