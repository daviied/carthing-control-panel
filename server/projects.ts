import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Project, ProjectStatus } from '../shared/types'
import { AUTO } from '../shared/projects'
import { GitHub } from './github'

interface Chat { url: string; name: string; named?: boolean }
interface Saved { repo?: string; chat?: Chat; used: number; keep?: boolean; hidden?: number; seen?: number; session?: string }

const CHAT = /^https:\/\/claude\.ai\/(?:chat|code)\/[\w-]{6,}/
const DAY = 86400e3
const short = (repo: string): string => repo.split('/')[1] || repo

/** "owner/name" of the GitHub remote of a folder, or null */
export function repoOf(folder: string): string | null {
  for (let d = resolve(folder), up = ''; d !== up; up = d, d = dirname(d)) {
    let git = join(d, '.git')
    if (!existsSync(git)) { if (dirname(d) === d) break; continue }
    try {
      if (statSync(git).isFile()) { // a worktree
        git = resolve(d, readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim())
        if (existsSync(join(git, 'commondir'))) git = resolve(git, readFileSync(join(git, 'commondir'), 'utf8').trim())
      }
      const text = readFileSync(join(git, 'config'), 'utf8'), origin = /\[remote "origin"\]([^[]*)/.exec(text)?.[1] || ''
      return /^\s*url\s*=\s*\S*github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/m.exec(origin)?.[1] || null
    } catch { return null }
  }
  return null
}

/** The folders where Claude Code worked on this computer. It reads only the folder name from the session files. */
export function claudeFolders(since: number, root = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')): { folder: string; at: number }[] {
  const out: { folder: string; at: number }[] = []
  let dirs: string[] = []
  try { dirs = readdirSync(root) } catch { return out }
  for (const d of dirs) {
    try {
      const files = readdirSync(join(root, d)).filter((f) => f.endsWith('.jsonl')).map((f) => ({ f: join(root, d, f), at: statSync(join(root, d, f)).mtimeMs })).filter((x) => x.at > since).sort((a, b) => b.at - a.at)
      if (!files[0]) continue
      const fd = openSync(files[0].f, 'r')
      try {
        const size = fstatSync(fd).size, b = Buffer.alloc(Math.min(size, 65536))
        readSync(fd, b, 0, b.length, size - b.length)
        const all = [...b.toString('utf8').matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)], last = all[all.length - 1]
        if (last) out.push({ folder: JSON.parse(last[1]), at: files[0].at })
      } finally { closeSync(fd) }
    } catch { /* a file that is not readable */ }
  }
  return out
}

/** Finds the projects that the user works on, and forgets them after some time without use. */
export class Projects {
  private list: Saved[] = []
  private days = 1
  private looked = 0
  private commits = new Map<string, number>()

  constructor(private file: string, private wanted: () => boolean, private github: GitHub, private show: (list: Project[]) => void) {
    try {
      const s = JSON.parse(readFileSync(file, 'utf8'))
      this.days = [1, 3, 7].includes(s.days) ? s.days : 1
      this.list = (Array.isArray(s.list) ? s.list : []).filter((p: any) => typeof p?.used === 'number' && (p.repo || p.chat))
    } catch { /* first start */ }
    this.publish()
  }
  get on(): boolean { return this.wanted() }

  private visible(): Saved[] { return this.list.filter((p) => !p.hidden).sort((a, b) => b.used - a.used).slice(0, AUTO) }
  /** The repositories that need a build status */
  repos(): string[] { return this.on ? this.visible().flatMap((p) => p.repo || []) : [] }
  chat(n: number): Chat | null { return this.visible()[n]?.chat || null }
  status(): ProjectStatus {
    return { on: this.on, days: this.days, list: this.list.filter((p) => !p.hidden).sort((a, b) => b.used - a.used).map((p) => ({ id: p.repo || p.chat!.url, ...this.view(p), used: p.used, keep: !!p.keep })) }
  }
  private view(p: Saved): Project { return { name: p.repo ? short(p.repo) : p.chat!.name, repo: p.repo || '', chat: p.chat?.name || '' } }

  save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify({ days: this.days, list: this.list }, null, 2), { mode: 0o600 })
    this.publish()
  }
  private publish(): void { this.show(this.visible().map((p) => this.view(p))) }

  command(c: any): ProjectStatus {
    const p = this.list.find((x) => (x.repo || x.chat?.url) === c?.id)
    if (c?.op === 'days' && [1, 3, 7].includes(c.days)) this.days = c.days
    else if (c?.op === 'keep' && p) { p.keep = !!c.on; p.used = Math.max(p.used, Date.now() - (p.keep ? 0 : this.days * DAY - 60000)) }
    else if (c?.op === 'remove' && p) { p.hidden = Date.now(); p.keep = false } // new work shows it again
    this.looked = 0
    this.save()
    return this.status()
  }

  /** The user worked on this. */
  touch(what: { repo?: string; chat?: { url: string; name?: string } }, at = Date.now()): void {
    if (!this.on || at < Date.now() - this.days * DAY) return
    const url = what.chat && CHAT.exec(what.chat.url)?.[0]
    if (!what.repo && !url) return
    const same = (a?: string, b?: string): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase()
    let p = this.list.find((x) => same(x.repo, what.repo)) || this.list.find((x) => url && x.chat?.url === url)
    if (!p) this.list.push(p = { used: 0 })
    if (p.hidden) { if (at <= p.hidden) return; delete p.hidden }
    if (what.repo && !p.repo) p.repo = what.repo
    if (url) {
      // A chat that was alone can now belong to a repository.
      this.list = this.list.filter((x) => x === p || x.chat?.url !== url || x.repo)
      const name = (what.chat!.name || '').replace(/\s*[-|–—·]\s*Claude( Code)?\s*$/i, '').trim().slice(0, 60), real = name && !/^(claude( code)?|claude\.ai.*|new chat)$/i.test(name) ? name : ''
      if (p.chat?.url !== url) p.chat = { url, name: real || (p.repo ? short(p.repo) : 'Claude chat') }
      else if (real && !p.chat.named) p.chat.name = real
    }
    // A save each minute is sufficient, if nothing else is different.
    const before = JSON.stringify(this.visible().map((x) => this.view(x))), old = p.used
    p.used = Math.max(old, at)
    if (p.used - old > 60000 || before !== this.last) this.save()
    this.last = JSON.stringify(this.visible().map((x) => this.view(x)))
  }
  private last = ''

  /** A browser tab, or a page in the Claude window of this app */
  visit(address: unknown, title: unknown): void {
    const url = String(address)
    if (CHAT.test(url)) return this.touch({ chat: { url, name: String(title || '') } })
    const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/.exec(url)?.[1]
    // Only repositories of the user. To read the code of other people is not a project.
    if (!repo) return
    const owner = repo.split('/')[0].toLowerCase(), { repos, user } = this.github.status()
    if (repos.some((r) => r.toLowerCase() === repo.toLowerCase()) || (!user && this.list.some((p) => p.repo?.toLowerCase().startsWith(owner + '/')))) this.touch({ repo })
  }
  /** A use on the Car Thing keeps the project, but does not move its buttons. */
  used(n: number): void { const p = this.visible()[n]; if (p) { p.seen = Date.now(); this.save() } }

  async refresh(): Promise<void> {
    if (!this.on) return
    const since = Date.now() - this.days * DAY
    const n = this.list.length
    this.list = this.list.filter((p) => p.keep || Math.max(p.used, p.seen || 0) > since)
    if (this.list.length !== n) this.save()
    if (Date.now() - this.looked > 60000) {
      this.looked = Date.now()
      for (const { folder, at } of claudeFolders(since)) { const repo = repoOf(folder); if (repo) this.touch({ repo }, at) }
      for (const r of await this.github.pushed()) this.touch({ repo: r.repo }, r.at)
    }
    // Claude Code writes the address of its session in each commit. This connects the chat to the repository.
    for (const p of this.visible()) {
      if (!p.repo) continue
      const b = this.github.build(p.repo)
      let s = b?.session
      if (b && !s && this.commits.get(p.repo) !== Math.floor(p.used / 600000)) { this.commits.set(p.repo, Math.floor(p.used / 600000)); s = await this.github.session(p.repo) }
      if (s && s !== p.session) { p.session = s; this.touch({ repo: p.repo, chat: { url: s } }, p.used); this.save() }
    }
  }
}
