/** "master", "mic", or "app:<name>" */
export type Target = string

export type MediaCmd = 'playpause' | 'next' | 'prev' | 'stop'
export type SystemCmd = 'lock' | 'sleep' | 'screenshot'

/** One thing that a button does. A list of them runs from the top to the bottom. */
export type Action =
  | { type: 'hotkey'; keys: string }
  | { type: 'text'; text: string }
  | { type: 'open'; target: string }
  | { type: 'launch'; target: string; name: string; args?: string } // an installed program, from the list in the editor
  | { type: 'command'; command: string }
  | { type: 'media'; cmd: MediaCmd }
  | { type: 'mute'; target: Target }
  | { type: 'level'; target: Target; mode: 'set' | 'up' | 'down'; value: number }
  | { type: 'system'; cmd: SystemCmd }
  | { type: 'output'; device: string } // device id, or "next"
  | { type: 'setvar'; name: string; mode: 'set' | 'add' | 'toggle'; value: string }
  | { type: 'delay'; ms: number }
  | { type: 'macro'; macro: string; mode: 'times' | 'loop'; times: number } // a loop runs until the next press
  | { type: 'stopmacros' }
  | { type: 'unifi'; item: string; op: 'toggle' | 'on' | 'off' | 'restart' | 'cycle' | 'limit'; down?: number; up?: number } // for a client, "off" blocks it. The limits are in Mb/s
  // These run on the screen:
  | { type: 'dial'; target: Target }
  | { type: 'page'; page: string } // page id, "next", or "prev"
  | { type: 'music' }
  | { type: 'claude'; chat: string } // chat id, or "" for the list
  | { type: 'build'; repo: string; view: 'progress' | 'page' | 'builds' } // "owner/name", or "auto1" for the newest project
  | { type: 'camera'; camera: string } // camera id, or "" for all cameras

/** If the live value matches, the button changes its look. A later rule wins over an earlier one. */
export interface Rule {
  name: string
  op: 'is' | 'not' | 'above' | 'below' | 'has'
  value: string
  color?: string
  fill?: boolean
  label?: string
  icon?: string
}

export interface Tile {
  id: string
  slot: number
  /** Can contain live values: $(cpu) */
  label: string
  /** Icon name, or "none" */
  icon: string
  /** PNG data URL. Replaces the icon. */
  image?: string
  color: string
  /** Use the color for the background */
  fill?: boolean
  big?: boolean
  confirm?: boolean
  /** Name of the live value that the button shows, "song", or "" */
  show: string
  /** For the live value "result": the command, and the seconds between two runs */
  command?: string
  every?: number
  /** Each press runs the next step */
  steps: Action[][]
  /** Runs if the user holds the button */
  hold: Action[]
  rules: Rule[]
}

export interface Page {
  id: string
  name: string
  kind: 'grid' | 'mixer' | 'cameras' | 'projects' | 'qos'
  /** Two top buttons, for example '12'. Pages without this use one top button each. */
  keys?: string
  tiles: Tile[]
}

/** A list of actions with a name. Many buttons can use it. */
export interface Macro { id: string; name: string; actions: Action[] }

export interface Config {
  version: 2
  dialStep: number
  pages: Page[]
  macros: Macro[]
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
export interface PanelState {
  audio: AudioState
  sys: SysState
  /** Button id to the number of its next step, from 0 */
  steps: Record<string, number>
  /** Button id to the output of its display command */
  results: Record<string, string>
  /** Variables of the user */
  vars: Record<string, string>
  /** Names of the macros that run in a loop now */
  loops: string[]
  /** Symbol to its price */
  stocks: Record<string, Quote>
  /** "owner/name" or "owner/name@branch" to the last build on GitHub */
  builds: Record<string, Build>
  /** Values of UniFi Network, for example "wifi/<id>": "On" */
  unifi: Record<string, string>
  /** All QoS policies, for the QoS page */
  qos: QosPolicy[]
  /** The newest first */
  projects: Project[]
}
/** Empty text = it has none */
export interface Project { name: string; repo: string; chat: string }
export interface ProjectStatus { on: boolean; days: number; list: (Project & { id: string; used: number; keep: boolean })[] }
export interface BuildJob { name: string; status: string; step: string; done: number; total: number; seconds: number }
/** The progress of one build. "usual" is the time of the last good build in seconds, or 0. */
export interface BuildView { name: string; repo: string; branch: string; title: string; status: string; message: string; seconds: number; usual: number; part: number; jobs: BuildJob[] }
export interface QosPolicy { id: string; name: string; limit: boolean }
export type UnifiKind = 'wifi' | 'client' | 'device' | 'port' | 'rule'
export interface UnifiItem { id: string; kind: UnifiKind; name: string; value: string }
export interface UnifiStatus { items: UnifiItem[]; message: string }
export interface Build { status: 'Passed' | 'Failed' | 'Running' | 'Waiting' | 'Cancelled' | 'No builds' | 'No access'; title: string; session?: string }
/** It never contains the token. */
export interface GitHubStatus { user: string; message: string; repos: string[] }
export interface Quote {
  price: number
  /** Percent, compared to the last close */
  change: number | null
  /** Prices of this day */
  line: number[]
}

export interface Camera { id: string; name: string; online: boolean; ptz: boolean }
export interface CameraPreset { slot: number; name: string }
/** UniFi Protect. It never contains the password. */
export interface ProtectStatus {
  state: 'off' | 'connecting' | 'ready' | 'error'
  message: string
  host: string
  user: string
  /** Reverse the directions of the arrows */
  flipX: boolean
  flipY: boolean
  cameras: Camera[]
}
/** A message to one screen: do this there */
export interface ScreenAction { action: Extract<Action, { type: 'dial' | 'page' | 'music' | 'camera' | 'claude' | 'build' }>; to: string | null }

export const EMPTY_STATE: PanelState = {
  audio: { master: null, mic: null, apps: [], outputs: [] },
  sys: { cpu: null, ram: null, gpu: null, temp: null, rx: null, tx: null },
  steps: {}, results: {}, vars: {}, loops: [], stocks: {}, builds: {}, projects: [], unifi: {}, qos: []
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
  update: UpdateStatus
  claude: ClaudeStatus
  browser: BrowserStatus
}

export interface UpdateStatus {
  state: 'off' | 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
  /** The new version, or "" */
  version: string
  message: string
  progress: number
  auto: boolean
  hasKey: boolean
  needsKey: boolean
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

/** The copy of a computer window on the Car Thing */
export interface VideoState {
  state: 'off' | 'waiting' | 'list' | 'starting' | 'on'
  message?: string
  name?: string
  /** Show the full window, not only the video in it */
  whole?: boolean
  windows?: { id: string; name: string; image: string }[]
  /** Most pictures each second */
  rate?: number
  /** Only for a video from a browser tab */
  media?: { position: number; duration: number; playing: boolean }
}
export const VIDEO_RATES = [20, 30, 60]
export interface BrowserStatus { online: boolean; folder: string }

/** A Claude chat on the Car Thing */
export interface ClaudeState {
  state: 'off' | 'list' | 'loading' | 'on'
  message?: string
  id?: string
  name?: string
  /** The page stays at the newest text */
  follow?: boolean
  /** Shows a picture of the page, not the text */
  picture?: boolean
  chats: { id: string; name: string }[]
}
/** Text of a chat. It replaces all blocks from number "from" on. */
export interface ClaudeText { from: number; blocks: ['u' | 'p' | 'h' | 'li' | 'code' | 't', string][]; busy: boolean }
export interface ClaudeStatus { chats: { id: string; name: string }[] }

export interface Program { name: string; target: string }

export const SLOTS = 12
export const PAIRS = ['12', '23', '34', '13', '24', '14']
export const MAX_PAGES = 4 + PAIRS.length
export const COLORS = ['#e8eaed', '#ff6b5e', '#ffb02e', '#e6df4c', '#4cd787', '#3cc8d8', '#6ea8ff', '#c58bff']

export const levelOf = (a: AudioState, target: Target): Level | null =>
  target === 'master' ? a.master
    : target === 'mic' ? a.mic
      : a.apps.find((x) => 'app:' + x.name.toLowerCase() === target.toLowerCase()) || null

export const targetName = (t: Target): string =>
  t === 'master' ? 'Main volume' : t === 'mic' ? 'Microphone' : t.replace(/^app:/, '')
