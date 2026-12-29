/** "master", "mic", or "app:<name>" */
export type Target = string

export type MediaCmd = 'playpause' | 'next' | 'prev' | 'stop'
export type SystemCmd = 'lock' | 'sleep' | 'screenshot'
export type Metric = 'cpu' | 'ram' | 'gpu' | 'temp' | 'net' | 'clock'

export type Step =
  | { type: 'hotkey'; keys: string }
  | { type: 'text'; text: string }
  | { type: 'open'; target: string }
  | { type: 'launch'; target: string; name: string; args?: string } // an installed program, from the list in the editor
  | { type: 'command'; command: string }
  | { type: 'media'; cmd: MediaCmd }
  | { type: 'delay'; ms: number }

export type Action =
  | Exclude<Step, { type: 'delay' }>
  | { type: 'macro'; steps: Step[] }
  | { type: 'volume'; target: Target }
  | { type: 'mute'; target: Target }
  | { type: 'system'; cmd: SystemCmd }
  | { type: 'output'; device: string } // device id, or "next"
  | { type: 'monitor'; metric: Metric }
  | { type: 'nowplaying' }

export interface Tile {
  id: string
  slot: number
  label: string
  icon: string
  /** PNG data URL. Replaces the icon. */
  image?: string
  color: string
  confirm?: boolean
  action: Action
}

export interface Page {
  id: string
  name: string
  kind: 'grid' | 'mixer'
  tiles: Tile[]
}

export interface Config {
  version: 1
  dialStep: number
  pages: Page[]
}

export interface Level { volume: number; muted: boolean }
export interface AudioState {
  master: Level | null
  mic: Level | null
  apps: (Level & { name: string })[]
  outputs: { id: string; name: string; active: boolean }[]
}
export interface SysState {
  cpu: number | null
  ram: number | null
  gpu: number | null
  temp: number | null
  rx: number | null
  tx: number | null
}
export interface PanelState { audio: AudioState; sys: SysState }

export const EMPTY_STATE: PanelState = {
  audio: { master: null, mic: null, apps: [], outputs: [] },
  sys: { cpu: null, ram: null, gpu: null, temp: null, rx: null, tx: null }
}

export interface Song {
  title: string
  artist: string
  album: string
  playing: boolean
  /** Seconds. null = the player does not tell */
  position: number | null
  duration: number | null
  artUrl?: string
}

export interface DeviceStatus {
  state: 'waiting' | 'working' | 'ready' | 'deskthing' | 'error'
  message: string
  brightness: number
  autostart: boolean
  version: string
  remote: RemoteStatus
}

/** Other computers. A "host" shows its panel on the Car Thing of a "guest". */
export interface RemoteStatus {
  name: string
  /** This computer is a host */
  allow: boolean
  addresses: string[]
  error: string
  pending: { name: string; code: string } | null
  guests: { id: string; name: string; online: boolean }[]
  /** This computer is a guest */
  hosts: { id: string; name: string; address: string }[]
  /** Computers in the network that allow connections */
  found: { id: string; name: string; address: string }[]
  active: string | null
  online: boolean
  pairing: { name: string; code: string; error: string } | null
}

export interface Program { name: string; target: string }

export const SLOTS = 12
export const MAX_PAGES = 4
export const COLORS = ['#e8eaed', '#ff6b5e', '#ffb02e', '#e6df4c', '#4cd787', '#3cc8d8', '#6ea8ff', '#c58bff']

export const levelOf = (a: AudioState, target: Target): Level | null =>
  target === 'master' ? a.master
    : target === 'mic' ? a.mic
      : a.apps.find((x) => 'app:' + x.name.toLowerCase() === target.toLowerCase()) || null

export const targetName = (t: Target): string =>
  t === 'master' ? 'Main volume' : t === 'mic' ? 'Microphone' : t.replace(/^app:/, '')
