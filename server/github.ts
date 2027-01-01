import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Build, Config, GitHubStatus } from '../shared/types'

/** The repositories that the buttons and the macros use, as "owner/name" or "owner/name@branch" */
export const reposOf = (c: Config): string[] =>
  [...new Set([...JSON.stringify([c.pages, c.macros]).matchAll(/\bbuild(?:_title)?:([\w.-]+\/[\w.-]+(?:@[\w./-]+)?)/g)].map((m) => m[1]))].slice(0, 20)

/** One commit can start more than one workflow. The button shows all of them as one result. */
export function readRuns(d: any): Build {
  const all: any[] = Array.isArray(d?.workflow_runs) ? d.workflow_runs : []
  if (!all.length) return { status: 'No builds', title: '' }
  // The list starts with the newest run. A second run of the same workflow replaces the first one.
  const seen = new Set<unknown>(), runs = all.filter((r) => r.head_sha === all[0].head_sha && !seen.has(r.workflow_id) && seen.add(r.workflow_id))
  const some = (...list: string[]): boolean => runs.some((r) => list.includes(r.status === 'completed' ? r.conclusion : r.status))
  const status = some('failure', 'timed_out', 'startup_failure') ? 'Failed' : some('in_progress') ? 'Running' : some('queued', 'waiting', 'requested', 'pending', 'action_required') ? 'Waiting' : some('cancelled') ? 'Cancelled' : 'Passed'
  return { status, title: String(all[0].display_title || '').slice(0, 200) }
}

/** The state of GitHub Actions. Public repositories work without a token, but GitHub permits only 60 requests each hour. */
export class GitHub {
  private token = ''
  private user = ''
  private message = ''
  private repos: string[] = []
  private known = new Map<string, { at: number; tag: string }>()
  private pause = 0
  private base = process.env.CONTROL_PANEL_GITHUB_URL || 'https://api.github.com'

  /** The token is not in config.json, because users export and share that file. */
  constructor(private file: string, private config: () => Config, private builds: Record<string, Build>, private onState: () => void) {
    try { const s = JSON.parse(readFileSync(file, 'utf8')); if (typeof s.token === 'string') { this.token = s.token; this.user = String(s.user || '') } } catch { /* not set up */ }
    if (this.token) void this.readRepos()
  }

  status(): GitHubStatus { return { user: this.user, message: this.message, repos: this.repos } }

  async command(c: any): Promise<GitHubStatus> {
    if (c?.op === 'remove') { rmSync(this.file, { force: true }); this.token = this.user = this.message = ''; this.repos = [] }
    else if (c?.op === 'connect') {
      const token = String(c.token || '').trim()
      if (!/^[\w-]{20,300}$/.test(token)) throw new Error('This is not a GitHub token')
      const r = await this.get('/user', token)
      if (!r.ok) throw new Error(r.status === 401 ? 'GitHub does not accept this token' : `GitHub answered with code ${r.status}`)
      this.token = token; this.user = String((await r.json() as any).login || ''); this.message = ''
      mkdirSync(dirname(this.file), { recursive: true })
      rmSync(this.file, { force: true })
      writeFileSync(this.file, JSON.stringify({ token, user: this.user }), { mode: 0o600 })
      await this.readRepos()
    }
    this.known.clear(); this.pause = 0
    return this.status()
  }

  private get(path: string, token = this.token, tag = ''): Promise<Response> {
    return fetch(this.base + path, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'carthing-control-panel', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(tag ? { 'If-None-Match': tag } : {}) } })
  }
  private async readRepos(): Promise<void> {
    try { const r = await this.get('/user/repos?sort=pushed&per_page=100'); if (r.ok) this.repos = (await r.json() as any[]).map((x) => String(x.full_name)) } catch { /* only for the list in the editor */ }
  }

  async refresh(): Promise<void> {
    if (Date.now() < this.pause) return
    const names = reposOf(this.config())
    for (const n of Object.keys(this.builds)) if (!names.includes(n)) { delete this.builds[n]; this.known.delete(n) }
    for (const n of names) {
      const old = this.known.get(n), active = /Running|Waiting/.test(this.builds[n]?.status || '')
      const every = this.token ? (active ? 10000 : 30000) : Math.max(60000, names.length * 65000)
      if (old && Date.now() - old.at < every) continue
      const now = { at: Date.now(), tag: old?.tag || '' }
      this.known.set(n, now)
      try {
        const [repo, branch] = [n.split('@')[0], n.split('@').slice(1).join('@')]
        const r = await this.get(`/repos/${repo}/actions/runs?per_page=20${branch ? '&branch=' + encodeURIComponent(branch) : ''}`, this.token, now.tag)
        if (r.status === 304) continue
        if (r.status === 429 || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) {
          const reset = Number(r.headers.get('x-ratelimit-reset')) * 1000
          this.pause = Math.min(Date.now() + 3600e3, Math.max(Date.now() + 60000, reset || 0))
          this.message = 'GitHub got too many requests. ' + (this.token ? '' : 'Add a token to prevent this. ') + 'The status continues automatically.'
          this.known.delete(n)
          return console.warn('GitHub: too many requests')
        }
        if (r.status === 401) { this.message = 'GitHub does not accept the token now. Add a new one.'; this.set(n, { status: 'No access', title: '' }); continue }
        // GitHub does not tell if a private repository exists.
        if (r.status === 403 || r.status === 404) { now.tag = ''; this.set(n, { status: 'No access', title: '' }); continue }
        if (!r.ok) throw new Error(`code ${r.status}`)
        this.message = ''
        this.set(n, readRuns(await r.json()))
        now.tag = r.headers.get('etag') || ''
      } catch (e) { console.warn(`GitHub, ${n}:`, (e as Error).message) } // keep the last status
    }
  }
  private set(n: string, b: Build): void { this.builds[n] = b; this.onState() }
}
