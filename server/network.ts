import { networkInterfaces } from 'node:os'
import { Action, Config, QosPolicy, UnifiItem, UnifiKind, UnifiStatus } from '../shared/types'

type Raw = any
type Source = 'health' | 'sta' | 'user' | 'wlan' | 'device' | 'traffic' | 'policy' | 'firewall' | 'forward' | 'route' | 'qos'
/** Sends a request with the sign-in of the console */
export interface UnifiConsole { ready(): boolean; raw(method: string, path: string, body?: unknown): Promise<Buffer> }

// The paths are the same as in github.com/Kane610/aiounifi, which Home Assistant uses. "v2" answers with a list, and not with { data }.
const SOURCES: Record<Source, { path: string; v2?: boolean; ms: number }> = {
  health: { path: '/stat/health', ms: 5000 }, sta: { path: '/stat/sta', ms: 10000 }, user: { path: '/rest/user', ms: 30000 },
  wlan: { path: '/rest/wlanconf', ms: 15000 }, device: { path: '/stat/device', ms: 10000 }, forward: { path: '/rest/portforward', ms: 30000 },
  firewall: { path: '/rest/firewallrule', ms: 30000 }, policy: { path: '/firewall-policies', v2: true, ms: 30000 },
  traffic: { path: '/trafficrules', v2: true, ms: 30000 }, route: { path: '/trafficroutes', v2: true, ms: 30000 },
  qos: { path: '/qos-rules', v2: true, ms: 15000 }
}
const RULES: Source[] = ['qos', 'policy', 'traffic', 'route', 'firewall', 'forward']
const KIND = { qos: 'QoS policy', policy: 'Firewall policy', traffic: 'Traffic rule', route: 'Traffic route', firewall: 'Firewall rule', forward: 'Port forward' } as Record<string, string>

/** The live values that the buttons and the macros use */
export const unifiNames = (c: Config): string[] => [...new Set([...JSON.stringify([c.pages, c.macros]).matchAll(/\bunifi:([\w:./-]{1,100})/g)].map((m) => m[1]))].slice(0, 120)

const needs = (name: string): Source[] => {
  const [kind, id] = name.split('/')
  return kind === 'clients' ? ['sta'] : kind === 'wifi' ? ['wlan'] : kind === 'wifi_clients' ? ['wlan', 'sta'] : kind === 'client' ? ['sta', 'user'] : kind === 'device' || kind === 'port' ? ['device']
    : kind === 'qos_limit' ? ['qos'] : kind === 'rule' ? (RULES.includes(id as Source) ? [id as Source] : []) : ['health']
}
/** The speed limits of a QoS policy, for example "↓ 5 Mb/s ↑ 1 Mb/s" */
const limitOf = (r: Raw): string => [['↓', r?.download_limit_kbps], ['↑', r?.upload_limit_kbps]].filter(([, v]) => typeof v === 'number' && v > 0).map(([a, v]) => `${a} ${v >= 1000 ? Math.round(v / 100) / 10 + ' Mb/s' : v + ' kb/s'}`).join(' ')
const nameOf = (r: Raw): string => String(r?.name || r?.description || r?.hostname || r?.model || r?.mac || 'No name').slice(0, 60)
const mac = (r: Raw): string => String(r?.mac || '').toLowerCase()
const rate = (bytes: unknown): string | null => {
  if (typeof bytes !== 'number') return null
  const m = (bytes * 8) / 1e6
  return m >= 100 ? `${Math.round(m)} Mb/s` : m >= 1 ? `${m.toFixed(1)} Mb/s` : `${Math.round(m * 1000)} kb/s`
}

/**
 * Controls UniFi Network on the same console as the cameras. It uses the interface of the web page, because the official
 * one cannot change all of these things. Ubiquiti does not document it, so it can change.
 */
export class UnifiNetwork {
  private cache = new Map<Source, { at: number; data: Raw[]; error: string }>()
  private loading = new Map<Source, Promise<Raw[]>>()
  private site = ''
  private restarts = new Map<string, { at: number; down: boolean }>()
  private modes = new Map<string, string>() // PoE mode of a port before this app turned it off
  private queue: Promise<unknown> = Promise.resolve()
  private busy = false

  constructor(private console: UnifiConsole, private config: () => Config, private state: Record<string, string>, private onState: () => void, private onQos: (list: QosPolicy[]) => void = () => {}) {}

  /** The console or the user changed. */
  reset(): void { this.cache.clear(); this.site = ''; this.restarts.clear(); for (const k of Object.keys(this.state)) delete this.state[k]; this.onState() }
  async works(): Promise<boolean> { try { await this.load('health', true); return true } catch { return false } }

  private async request(method: string, path: string, body?: unknown, v2 = false): Promise<Raw[]> {
    if (!this.site && path !== '') {
      const sites = JSON.parse((await this.console.raw('GET', '/proxy/network/api/self/sites')).toString())?.data
      const list: Raw[] = Array.isArray(sites) ? sites.filter((s) => /^[\w-]+$/.test(s?.name)) : []
      if (!list.length) throw new Error('This user has no access to UniFi Network. Change that on the console.')
      this.site = (list.find((s) => s.name === 'default') || list[0]).name
    }
    const b = await this.console.raw(method, `/proxy/network${v2 ? '/v2/api/site/' : '/api/s/'}${this.site}${path}`, body)
    let d: Raw
    try { d = b.length ? JSON.parse(b.toString()) : [] } catch { throw new Error('This console has no UniFi Network') }
    if (d?.meta?.rc === 'error') throw new Error(`The console answered: ${String(d.meta.msg || 'error').slice(0, 100)}`)
    return Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : []
  }
  /** Two users of the same list share one request. */
  private load(s: Source, fresh = false): Promise<Raw[]> {
    const old = this.cache.get(s), now = this.loading.get(s)
    if (now && !fresh) return now
    if (old && !fresh && Date.now() - old.at < SOURCES[s].ms) return old.error ? Promise.reject(new Error(old.error)) : Promise.resolve(old.data)
    const at = Date.now()
    const p = this.request('GET', SOURCES[s].path, undefined, SOURCES[s].v2).then((data) => {
      // An answer from before a change must not replace the change.
      if ((this.cache.get(s)?.at || 0) <= at) this.cache.set(s, { at, data, error: '' })
      return data
    }, (e) => { this.cache.set(s, { at, data: [], error: e.message }); throw e }).finally(() => { if (this.loading.get(s) === p) this.loading.delete(s) })
    this.loading.set(s, p)
    return p
  }
  private have(s: Source): Raw[] | null { const c = this.cache.get(s); return c && !c.error ? c.data : null }

  /** Reads only the lists that the buttons need. */
  async refresh(): Promise<void> {
    const names = this.names()
    if (this.busy || !this.console.ready()) return
    this.busy = true
    try { await Promise.allSettled([...new Set(names.flatMap(needs))].map((s) => this.load(s))) } finally { this.busy = false }
    this.update()
  }
  private page(): boolean { return this.config().pages.some((p) => p.kind === 'qos') }
  private names(): string[] {
    const all = this.page() ? ['rule/qos/', ...(this.have('qos') || []).slice(0, 12).flatMap((r) => [`rule/qos/${r._id}`, `qos_limit/${r._id}`])] : []
    return [...new Set([...unifiNames(this.config()), ...all])]
  }
  private update(names = this.names()): void {
    this.onQos(this.page() ? (this.have('qos') || []).filter((r) => /^[\w-]{1,60}$/.test(r?._id)).map((r) => ({ id: r._id, name: nameOf(r), limit: !!limitOf(r) })) : [])
    const before = JSON.stringify(this.state)
    for (const k of Object.keys(this.state)) if (!names.includes(k)) delete this.state[k]
    for (const n of names) { const v = this.value(n); if (v === null) delete this.state[n]; else this.state[n] = v }
    if (JSON.stringify(this.state) !== before) this.onState()
  }

  private value(name: string): string | null {
    const [kind, id, more] = name.split('/')
    if (needs(name).some((s) => !this.have(s))) return null
    const on = (b: unknown): string => (b ? 'On' : 'Off')
    switch (kind) {
      case 'internet': case 'latency': case 'down': case 'up': {
        const list = this.have('health')!, www = list.find((h) => h.subsystem === 'www'), wan = list.find((h) => h.subsystem === 'wan')
        if (!www && !wan) return null
        if (kind === 'internet') return ['ok', 'warning'].includes((www?.status && www.status !== 'unknown' ? www : wan)?.status) ? 'Online' : 'Offline'
        if (kind === 'latency') return typeof www?.latency === 'number' ? String(Math.round(www.latency)) : null
        const key = kind === 'down' ? 'rx_bytes-r' : 'tx_bytes-r'
        return rate(www?.[key] ?? wan?.[key])
      }
      case 'clients': return String(this.have('sta')!.length)
      case 'wifi': { const w = this.have('wlan')!.find((x) => x._id === id); return w ? on(w.enabled) : null }
      case 'wifi_clients': { const w = this.have('wlan')!.find((x) => x._id === id); return w ? String(this.have('sta')!.filter((s) => !s.is_wired && (s.wlanconf_id ? s.wlanconf_id === id : s.essid === w.name)).length) : null }
      case 'client': return this.have('user')!.find((u) => mac(u) === id)?.blocked ? 'Blocked' : this.have('sta')!.some((s) => mac(s) === id) ? 'Online' : 'Offline'
      case 'device': {
        const d = this.have('device')!.find((x) => mac(x) === id), r = this.restarts.get(id)
        if (!d) return null
        const up = d.state === 1
        if (r) {
          if (!up) r.down = true
          // The console needs some time to see that a device stopped.
          if ((up && r.down) || Date.now() - r.at > (r.down ? 600000 : 180000)) this.restarts.delete(id)
          else return 'Restarting'
        }
        return up ? 'Online' : d.state === 4 ? 'Updating' : d.state === 5 ? 'Starting' : 'Offline'
      }
      case 'port': { const p = this.port(id, more); return p ? on(p.poe_mode !== 'off') : null }
      case 'qos_limit': return limitOf(this.have('qos')!.find((x) => x._id === id)) || null
      case 'rule': { const r = this.have(id as Source)!.find((x) => x._id === more); return r ? on(r.enabled) : null }
    }
    return null
  }
  private port(id: string, n: string): Raw { return this.have('device')?.find((x) => mac(x) === id)?.port_table?.find((p: Raw) => p.port_idx === +n && p.port_poe) }

  /** All things that a button can control, for the editor */
  async list(): Promise<UnifiStatus> {
    if (!this.console.ready()) return { items: [], message: 'Connect the UniFi console at the top of this page first' }
    const all = Object.keys(SOURCES) as Source[], got = await Promise.allSettled(all.map((s) => this.load(s)))
    const error = (got[all.indexOf('health')] as PromiseRejectedResult).reason?.message || (got[all.indexOf('wlan')] as PromiseRejectedResult).reason?.message || ''
    const items: UnifiItem[] = [], add = (kind: UnifiKind, id: string, name: string): void => { if (/^[\w:./-]{1,90}$/.test(id)) items.push({ id, kind, name, value: this.value(id) || '' }) }
    for (const w of this.have('wlan') || []) add('wifi', `wifi/${w._id}`, nameOf(w))
    const online = new Map((this.have('sta') || []).map((s) => [mac(s), s]))
    const users = new Map([...online, ...(this.have('user') || []).map((u): [string, Raw] => [mac(u), { ...online.get(mac(u)), ...u }])])
    // A house can have thousands of old clients. Show the ones that are online or blocked, or have a name.
    for (const [m, u] of users) if (m && (online.has(m) || u.blocked || u.name)) add('client', `client/${m}`, nameOf(u))
    for (const d of this.have('device') || []) {
      if (!mac(d)) continue
      add('device', `device/${mac(d)}`, nameOf(d))
      for (const p of d.port_table || []) if (p.port_poe && Number.isInteger(p.port_idx)) add('port', `port/${mac(d)}/${p.port_idx}`, `${nameOf(d)}: ${p.name || 'Port ' + p.port_idx}`)
    }
    for (const s of RULES) for (const r of this.have(s) || []) if (r._id && !r.predefined) add('rule', `rule/${s}/${r._id}`, `${nameOf(r)} (${KIND[s]})`)
    const order: UnifiKind[] = ['wifi', 'client', 'device', 'port', 'rule']
    items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    return { items: items.slice(0, 3000), message: error }
  }

  /** Changes run one after the other, because some of them send a full list back. */
  run(a: Extract<Action, { type: 'unifi' }>): Promise<string> {
    const p = this.queue.then(() => this.change(a))
    this.queue = p.catch(() => {})
    return p
  }
  private async change({ item, op, down, up }: Extract<Action, { type: 'unifi' }>): Promise<string> {
    if (!item) throw new Error('Nothing is set. Select a UniFi item in the editor.')
    const [kind, id, more] = item.split('/'), gone = new Error('This UniFi item does not exist now')
    const done = (s: Source): void => { const c = this.cache.get(s); if (c) c.at = Date.now(); this.update() }
    const want = (now: boolean): boolean => (op === 'toggle' ? !now : op === 'on')
    // This computer must not lock itself out.
    const own = new Set(Object.values(networkInterfaces()).flatMap((l) => (l || []).map((i) => i.mac.toLowerCase())).filter((m) => m !== '00:00:00:00:00:00'))
    const me = async (): Promise<Raw[]> => (await this.load('sta', true).catch(() => [])).filter((s) => own.has(mac(s)))

    if (kind === 'wifi') {
      const w = (await this.load('wlan', true)).find((x) => x._id === id)
      if (!w) throw gone
      const on = want(!!w.enabled)
      if (!on && (await me()).some((s) => !s.is_wired && (s.wlanconf_id ? s.wlanconf_id === id : s.essid === w.name))) throw new Error(`This computer uses ${nameOf(w)}, so it could not turn it on again`)
      await this.request('PUT', `/rest/wlanconf/${id}`, { enabled: on })
      w.enabled = on; done('wlan')
      return `${nameOf(w)} is ${on ? 'on' : 'off'}`
    }
    if (kind === 'client') {
      const users = await this.load('user', true), u = users.find((x) => mac(x) === id) || (await this.load('sta')).find((x) => mac(x) === id)
      if (!u) throw gone
      const allow = want(!u.blocked)
      if (!allow && own.has(id)) throw new Error('This is the computer that you use now')
      await this.request('POST', '/cmd/stamgr', { cmd: allow ? 'unblock-sta' : 'block-sta', mac: id })
      if (!users.includes(u)) users.push(u)
      u.blocked = !allow; done('user')
      return `${nameOf(u)} is ${allow ? 'not blocked now' : 'blocked'}`
    }
    if (kind === 'device' || kind === 'port') {
      const d = (await this.load('device', true)).find((x) => mac(x) === id)
      if (!d) throw gone
      if (kind === 'device') {
        if (d.state !== 1) throw new Error(`${nameOf(d)} is not online`)
        await this.request('POST', '/cmd/devmgr', { cmd: 'restart', mac: id, reboot_type: 'soft' })
        this.restarts.set(id, { at: Date.now(), down: false }); done('device')
        return `${nameOf(d)} restarts`
      }
      const p = this.port(id, more), name = `${nameOf(d)}: ${p?.name || 'Port ' + more}`
      if (!p) throw gone
      const now = p.poe_mode !== 'off', on = op === 'cycle' || want(now)
      if ((!on || op === 'cycle') && (await me()).some((s) => s.is_wired && String(s.sw_mac).toLowerCase() === id && s.sw_port === +more)) throw new Error('This computer uses this port')
      if (op === 'cycle') {
        if (!now) throw new Error(`${name} has no power now`)
        await this.request('POST', '/cmd/devmgr', { cmd: 'power-cycle', mac: id, port_idx: +more })
        return `${name}: power off and on`
      }
      if (on === now) return `${name}: power is ${on ? 'on' : 'off'}`
      if (!on) this.modes.set(item, String(p.poe_mode || 'auto'))
      const mode = on ? this.modes.get(item) || 'auto' : 'off'
      // The console replaces the full list, so the settings of the other ports go back as they are.
      const list: Raw[] = structuredClone(Array.isArray(d.port_overrides) ? d.port_overrides : []), old = list.find((o) => o.port_idx === +more)
      if (old) old.poe_mode = mode
      else list.push({ port_idx: +more, poe_mode: mode, ...(p.portconf_id ? { portconf_id: p.portconf_id } : {}) })
      await this.request('PUT', `/rest/device/${d._id}`, { port_overrides: list })
      p.poe_mode = mode; d.port_overrides = list; done('device')
      return `${name}: power is ${on ? 'on' : 'off'}`
    }
    if (kind === 'rule' && RULES.includes(id as Source)) {
      const s = id as Source, r = (await this.load(s, true)).find((x) => x._id === more)
      if (!r) throw gone
      if (op === 'limit') {
        // The name of a field is sure only if the policy has it already.
        const next = { ...r }, set = (k: string, v: number | undefined, what: string): void => {
          if (!v) return
          if (typeof r[k] !== 'number') throw new Error(`${nameOf(r)} has no ${what} limit. Set one in UniFi first.`)
          next[k] = Math.round(v * 1000)
        }
        if (s !== 'qos' || (!down && !up)) throw new Error('No limit is set. Set it in the editor.')
        set('download_limit_kbps', down, 'download'); set('upload_limit_kbps', up, 'upload')
        await this.request('PUT', `${SOURCES[s].path}/${more}`, next, true)
        Object.assign(r, next); done(s)
        return `${nameOf(r)}: ${limitOf(r)}`
      }
      const on = want(!!r.enabled)
      await this.request('PUT', `${SOURCES[s].path}/${more}`, { ...r, enabled: on }, SOURCES[s].v2)
      r.enabled = on; done(s)
      return `${nameOf(r)} is ${on ? 'on' : 'off'}`
    }
    throw gone
  }
}
