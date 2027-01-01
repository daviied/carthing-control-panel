import { Config, Project, QosPolicy, SLOTS, Tile } from './types'
import { preset } from './config'

/** "auto1" is the newest project, "auto2" is the next one. */
export const AUTO = 6
export const autoOf = (name: string): number | null => { const m = /^auto([1-6])$/.exec(name); return m ? +m[1] - 1 : null }
export const usesAuto = (c: Config): boolean => /"kind":"projects"|"(?:build:|build_title:)?auto[1-6]"|\$\((?:build:auto|build_title:auto|project:|chat:)[1-6]\)/.test(JSON.stringify([c.pages, c.macros]))

/** The buttons of a project page: the chat and the build of each project, side by side */
export function projectTiles(list: Project[]): Tile[] {
  const tiles: Tile[] = []
  list.slice(0, AUTO).forEach((p, i) => {
    const n = `auto${i + 1}`
    if (p.chat) tiles.push({ id: n + ':chat', slot: i * 2, label: `$(chat:${i + 1})`, icon: 'message-circle', color: '#c08bff', show: '', steps: [[{ type: 'claude', chat: n }]], hold: [], rules: [] })
    if (p.repo) tiles.push({ id: n + ':build', slot: i * 2 + 1, label: `$(project:${i + 1})`, icon: 'git-branch', color: '#e8eaed', ...preset({ type: 'build', repo: n, view: 'progress' })! })
  })
  return tiles
}

/** The buttons of a QoS page: one for each policy of UniFi Network */
export const qosTiles = (list: QosPolicy[]): Tile[] => list.slice(0, SLOTS).map((p, slot) =>
  ({ id: `qos:${p.id}`, slot, label: p.name.replace(/\$\(/g, '(') + (p.limit ? `\n$(unifi:qos_limit/${p.id})` : ''), icon: 'gauge', color: '#e8eaed', ...preset({ type: 'unifi', item: `rule/qos/${p.id}`, op: 'toggle' })! }))
