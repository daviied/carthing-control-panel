import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Build, BuildJob, BuildView, Config, GitHubStatus } from '../shared/types'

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
  const session = SESSION.exec(String(all[0].head_commit?.message || ''))?.[0]
  return { status, title: String(all[0].display_title || '').slice(0, 200), ...(session ? { session } : {}) }
}
const SESSION = /https:\/\/claude\.ai\/code\/session_\w+/
const word = (r: any): string => (r.status === 'completed' ? ({ success: 'Passed', failure: 'Failed', timed_out: 'Failed', startup_failure: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped', neutral: 'Passed' } as Record<string, string>)[r.conclusion] || 'Passed' : r.status === 'in_progress' ? 'Running' : 'Waiting')
const span = (a: unknown, b: unknown): number => Math.max(0, Math.round(((b ? Date.parse(String(b)) : Date.now()) - Date.parse(String(a))) / 1000) || 0)

/** All jobs of the newest commit, for the progress view */
export function readProgress(d: any, jobs: any[]): Omit<BuildView, 'name' | 'repo' | 'message'> & { runs: any[]; url: string } {
  const all: any[] = Array.isArray(d?.workflow_runs) ? d.workflow_runs : [], seen = new Set<unknown>()
  const runs = all.filter((r) => r.head_sha === all[0].head_sha && !seen.has(r.workflow_id) && seen.add(r.workflow_id)), { status, title } = readRuns(d)
  const list: BuildJob[] = jobs.map((j) => {
    const steps: any[] = Array.isArray(j.steps) ? j.steps : [], step = steps.find((s) => (word(j) === 'Failed' ? s.conclusion === 'failure' : s.status === 'in_progress'))
    return { name: String(j.name).slice(0, 100), status: word(j), step: String(step?.name || '').slice(0, 100), done: steps.filter((s) => s.status === 'completed').length, total: steps.length, seconds: j.status === 'queued' || j.conclusion === 'skipped' ? 0 : span(j.started_at, j.completed_at) }
  })
  const active = runs.some((r) => r.status !== 'completed'), from = runs.map((r) => r.run_started_at).sort()[0], to = runs.map((r) => r.updated_at).sort().pop()
  const usual = Math.max(0, ...runs.map((r) => { const o = all.find((x) => x.workflow_id === r.workflow_id && x.id !== r.id && x.conclusion === 'success'); return o ? span(o.run_started_at, o.updated_at) : 0 }))
  const sum = (k: 'done' | 'total'): number => list.reduce((n, j) => n + Math.max(j[k], k === 'total' ? 1 : j.status === 'Passed' ? 1 : 0), 0)
  return { status, title, branch: String(all[0]?.head_branch || ''), seconds: runs.length ? span(from, active ? null : to) : 0, usual: active ? usual : 0, part: list.length ? sum('done') / sum('total') : 0, jobs: list, runs, url: String(runs.find((r) => word(r) === 'Failed')?.html_url || runs[0]?.html_url || '') }
}

/** The state of GitHub Actions. Public repositories work without a token, but GitHub permits only 60 requests each hour. */
export class GitHub {
  private token = ''
  private user = ''
  private message = ''
  private repos: string[] = []
  private known = new Map<string, { at: number; tag: string }>()
  private pause = 0
  private left = 60
  private finished = new Map<string, any[]>() // jobs of completed runs
  /** Repositories of the automatic projects */
  more: () => string[] = () => []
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
    const names = [...new Set([...reposOf(this.config()), ...this.more()])]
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
  build(repo: string): Build | undefined { return this.builds[repo] }
  /** Repositories of the user with their last push. This needs a token. */
  async pushed(): Promise<{ repo: string; at: number }[]> {
    if (!this.token || Date.now() < this.pause) return []
    try {
      const r = await this.get('/user/repos?sort=pushed&per_page=20&affiliation=owner,collaborator')
      return r.ok ? (await r.json() as any[]).map((x) => ({ repo: String(x.full_name), at: Date.parse(x.pushed_at) || 0 })) : []
    } catch { return [] }
  }
  /** The Claude Code session in the newest commits, for a repository without builds */
  async session(repo: string): Promise<string | undefined> {
    if (Date.now() < this.pause) return
    try { const r = await this.get(`/repos/${repo}/commits?per_page=5`); return r.ok ? (await r.json() as any[]).map((c) => SESSION.exec(String(c.commit?.message || ''))?.[0]).find(Boolean) : undefined } catch { return }
  }
  /** Seconds to the next look at a build in the progress view */
  wait(active: boolean): number { return this.token ? (active ? 4 : 15) : this.left > 25 ? 20 : 90 }

  async progress(n: string): Promise<{ view: BuildView; url: string }> {
    const [repo, branch] = [n.split('@')[0], n.split('@').slice(1).join('@')]
    const fail = (message: string): { view: BuildView; url: string } => ({ url: `https://github.com/${repo}/actions`, view: { name: '', repo, branch, title: '', status: '', message, seconds: 0, usual: 0, part: 0, jobs: [] } })
    if (!repo.includes('/')) return fail('No repository is set')
    if (Date.now() < this.pause) return fail(this.message)
    const read = async (path: string): Promise<any> => {
      const r = await this.get(path)
      this.left = Number(r.headers.get('x-ratelimit-remaining') ?? this.left)
      if (r.status === 403 && this.left === 0) { this.pause = Math.max(Date.now() + 60000, Number(r.headers.get('x-ratelimit-reset')) * 1000 || 0); this.message = 'GitHub got too many requests. ' + (this.token ? '' : 'Add a token in the editor.'); throw new Error(this.message) }
      if (r.status === 403 || r.status === 404 || r.status === 401) throw new Error('No access. A private repository needs a token in the editor.')
      if (!r.ok) throw new Error(`GitHub answered with code ${r.status}`)
      return r.json()
    }
    try {
      const d = await read(`/repos/${repo}/actions/runs?per_page=30${branch ? '&branch=' + encodeURIComponent(branch) : ''}`), { runs } = readProgress(d, [])
      if (this.builds[n]) this.set(n, readRuns(d))
      const jobs = (await Promise.all(runs.slice(0, 5).map(async (r) => {
        const key = `${r.id}:${r.run_attempt}`, old = this.finished.get(key)
        if (old) return old
        const list = (await read(`/repos/${repo}/actions/runs/${Number(r.id)}/jobs?per_page=50`)).jobs || []
        if (r.status === 'completed') { if (this.finished.size > 50) this.finished.clear(); this.finished.set(key, list) }
        return list
      }))).flat()
      const { runs: _, url, ...v } = readProgress(d, jobs)
      return { url: url || `https://github.com/${repo}/actions`, view: { name: '', repo, message: '', ...v } }
    } catch (e) { return fail(/fetch failed|abort|timeout/i.test((e as Error).message) ? 'GitHub does not answer' : (e as Error).message) }
  }
  private set(n: string, b: Build): void { this.builds[n] = b; this.onState() }
}
