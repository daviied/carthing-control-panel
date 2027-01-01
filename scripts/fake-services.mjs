// A fake UniFi console and a fake Yahoo Finance, for the tests.
import { createServer as tls } from 'node:https'
import { createServer } from 'node:http'

// The rules of Protect 7.1, as github.com/pueblokc/helmsman describes them
const within = (v, a, b) => typeof v === 'number' && v >= a && v <= b
const validMove = ({ type, payload: q }) =>
  type === 'continuous' ? ['x', 'y', 'z'].every((k) => within(q[k], -1000, 1000))
    : type === 'relative' ? within(q.panPos, -4095, 4095) && within(q.tiltPos, -4095, 4095) && within(q.panSpeed, 0, 1000) && within(q.tiltSpeed, 0, 1000) && q.scale === 'normalized'
      : false

const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)))

export async function fakeUnifi(identity, jpeg) {
  const got = { moves: [], logins: 0, noToken: 0, snapshots: 0 }
  let session = '', expireNext = false
  const steps = { min: 1, max: 35201 }
  const cameras = [
    { id: 'cam1', name: 'Driveway', state: 'CONNECTED', isAdopted: true, featureFlags: { isPtz: true, pan: { steps, degrees: { min: 0, max: 360 } }, tilt: { steps: { min: 1, max: 9901 }, degrees: { min: -20, max: 90 } }, zoom: { ratio: 22, steps: { min: 0, max: 2100 } } } },
    { id: 'cam2', name: 'Garden', state: 'CONNECTED', isAdopted: true, featureFlags: { isPtz: false } },
    { id: 'cam3', name: 'Old', state: 'DISCONNECTED', isAdopted: true, featureFlags: {} }]
  // ---- UniFi Network
  const net = got.net = {
    writes: [], reads: [], denied: false, old: false,
    wlan: [{ _id: 'w1', name: 'Home', enabled: true, x_passphrase: 'wifi-secret' }, { _id: 'w2', name: 'Guest', enabled: false }],
    sta: [{ mac: 'aa:00:00:00:00:01', hostname: 'phone', essid: 'Home', wlanconf_id: 'w1', is_wired: false }, { mac: 'aa:00:00:00:00:02', name: 'TV', is_wired: true, sw_mac: '78:00:00:00:00:01', sw_port: 2 }],
    user: [{ mac: 'aa:00:00:00:00:01', hostname: 'phone' }, { mac: 'aa:00:00:00:00:02', name: 'TV' }, { mac: 'aa:00:00:00:00:03', hostname: 'visitor' }, { mac: 'aa:00:00:00:00:04', name: 'Console', blocked: true }],
    device: [{ _id: 'd1', mac: '78:00:00:00:00:01', name: 'Switch', state: 1, port_overrides: [{ port_idx: 1, name: 'Uplink', portconf_id: 'pc1', poe_mode: 'auto' }], port_table: [{ port_idx: 1, name: 'Uplink', port_poe: true, poe_mode: 'auto' }, { port_idx: 2, name: 'Port 2', port_poe: true, poe_mode: 'auto', portconf_id: 'pc9' }, { port_idx: 3, name: 'SFP', port_poe: false }] },
      { _id: 'd2', mac: '78:00:00:00:00:02', name: 'Hall AP', state: 1 }],
    policy: [{ _id: 'p1', name: 'Block kids', enabled: false, action: 'BLOCK', source: { zone_id: 'z' } }, { _id: 'p2', name: 'Allow all', enabled: true, predefined: true }],
    traffic: [{ _id: 't1', description: 'No games', enabled: true, target_devices: [{ type: 'ALL_CLIENTS' }] }], route: [], qos: [{ _id: '1f05a4d5-cfd9-4870-85ae-e3f02ea8540c', name: 'Limit kids', enabled: false, objective: 'LIMIT_AND_PRIORITIZE', index: 1, download_limit_kbps: 5000, source: { matching_target: 'CLIENT', client_macs: ['aa:00:00:00:00:01'] } }, { _id: 'q2', name: 'Calls first', enabled: true, objective: 'PRIORITIZE', index: 2 }], forward: [{ _id: 'f1', name: 'Web', enabled: true, dst_port: '80', fwd: '10.0.0.2' }], firewall: [],
    health: [{ subsystem: 'wan', status: 'ok' }, { subsystem: 'www', status: 'ok', latency: 11.6, 'rx_bytes-r': 2500000, 'tx_bytes-r': 12500 }]
  }
  const network = (method, path, b, json) => {
    if (net.denied) return json(403, { meta: { rc: 'error', msg: 'api.err.NoPermission' }, data: [] })
    const list = (d) => json(200, { meta: { rc: 'ok' }, data: d })
    if (path === '/api/self/sites') return list([{ name: 'default', desc: 'Default' }])
    const names = { '/api/s/default/rest/wlanconf': 'wlan', '/api/s/default/stat/sta': 'sta', '/api/s/default/rest/user': 'user', '/api/s/default/stat/device': 'device', '/api/s/default/rest/device': 'device', '/api/s/default/stat/health': 'health', '/api/s/default/rest/portforward': 'forward', '/api/s/default/rest/firewallrule': 'firewall', '/v2/api/site/default/firewall-policies': 'policy', '/v2/api/site/default/trafficrules': 'traffic', '/v2/api/site/default/trafficroutes': 'route', '/v2/api/site/default/qos-rules': 'qos' }
    if (method === 'GET') { const k = names[path]; net.reads.push(k); if (!k || (net.old && k === 'policy')) return json(404, {}); return path.startsWith('/v2') ? json(200, net[k]) : list(net[k]) }
    net.writes.push([method, path, b])
    if (method === 'PUT') { const i = path.lastIndexOf('/'), item = net[names[path.slice(0, i)]]?.find((x) => x._id === path.slice(i + 1)); if (!item) return json(404, {}); Object.assign(item, b); if (b.port_overrides) for (const o of b.port_overrides) Object.assign(item.port_table.find((p) => p.port_idx === o.port_idx), o); return path.startsWith('/v2') ? json(200, item) : list([item]) }
    if (path.endsWith('/cmd/stamgr')) { net.user.find((u) => u.mac === b.mac).blocked = b.cmd === 'block-sta'; return list([]) }
    if (path.endsWith('/cmd/devmgr')) return list([])
    json(404, {})
  }
  const server = tls({ key: identity.key, cert: identity.cert }, (req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      const path = req.url.split('?')[0], json = (code, x, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(x)) }
      if (path === '/') return json(200, {}, { 'x-csrf-token': 'first' })
      if (path === '/api/auth/login') {
        got.logins++
        const b = JSON.parse(body)
        if (b.username !== 'panel' || b.password !== 'secret-pw') return json(401, {})
        session = 'TOKEN=t' + got.logins
        return json(200, {}, { 'set-cookie': session + '; path=/; secure; httponly', 'x-csrf-token': 'csrf' + got.logins })
      }
      if (expireNext) { expireNext = false; session = '' }
      if (!session || req.headers.cookie !== session) return json(401, {})
      if (req.method !== 'GET' && req.headers['x-csrf-token'] !== 'csrf' + got.logins) { got.noToken++; return json(403, {}) }
      if (path.startsWith('/proxy/network/')) return network(req.method, path.slice(14), body && JSON.parse(body), json)
      if (got.noProtect) return json(403, {})
      const p = path.replace('/proxy/protect/api/cameras', '')
      if (p === '') return json(200, cameras)
      if (p.endsWith('/snapshot')) { got.snapshots++; got.last = req.url; return setTimeout(() => { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(typeof jpeg === 'function' ? jpeg(p, got) : jpeg) }, 60) }
      if (p === '/cam1/ptz/preset') return json(200, [{ id: 'a', name: 'Gate', slot: 0, ptz: {} }, { id: 'b', name: 'Front door', slot: 1, ptz: {} }])
      if (p === '/cam1/ptz/position') return json(200, { degree: { pan: 0, tilt: 0, zoom: 1 }, steps: { pan: 1, tilt: 1, zoom: 0, focus: 0 } })
      if (p === '/cam1/move' && !validMove(JSON.parse(body))) return json(400, { error: 'Invalid request body' })
      if (p === '/cam1/move' || p.startsWith('/cam1/ptz/goto/')) { got.moves.push(p === '/cam1/move' ? JSON.parse(body) : p); return json(200, {}) }
      json(404, {})
    })
  })
  const port = await listen(server)
  return { port, got, server, expire: () => { expireNext = true }, setCert: (i) => server.setSecureContext({ key: i.key, cert: i.cert }), drop: () => server.closeAllConnections() }
}

export async function fakeYahoo() {
  const got = { urls: [], limit: false }
  const server = createServer((req, res) => {
    got.urls.push(req.url)
    const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(req.url)[1])
    if (got.limit) { res.writeHead(429); return res.end('Too Many Requests') }
    if (symbol === 'NOPE') { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } })) }
    const base = { AAPL: 200, '^GSPC': 6000, 'BTC-USD': 90000 }[symbol] || 50, dir = symbol === '^GSPC' ? -1 : 1
    const close = Array.from({ length: 78 }, (_, i) => (i === 5 ? null : base * (1 + dir * (i / 78) * 0.025 + Math.sin(i / 4) * 0.004)))
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ chart: { result: [{ meta: { symbol, currency: 'USD', regularMarketPrice: base * (1 + dir * 0.025), chartPreviousClose: base }, timestamp: [], indicators: { quote: [{ close }] } }], error: null } }))
  })
  return { url: `http://127.0.0.1:${await listen(server)}`, got, server }
}

export async function fakeGitHub() {
  const TOKEN = 'github_pat_' + 'a1'.repeat(20), got = { urls: [], auth: [], limit: false, runs: [], unchanged: 0, jobs: [], repos: [{ full_name: 'me/app', pushed_at: '2020-01-01T00:00:00Z' }, { full_name: 'me/secret', pushed_at: '2020-01-01T00:00:00Z' }] }
  const server = createServer((req, res) => {
    const json = (code, d, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(d)) }
    const auth = req.headers.authorization
    got.urls.push(req.url); got.auth.push(auth)
    if (auth && auth !== `Bearer ${TOKEN}`) return json(401, { message: 'Bad credentials' })
    if (req.url === '/user') return json(200, { login: 'tester' })
    if (req.url.startsWith('/user/repos')) return json(200, got.repos)
    if (/\/jobs\?/.test(req.url)) return json(200, { jobs: got.jobs })
    if (/\/commits\?/.test(req.url)) return json(200, [{ commit: { message: 'Work\n\nClaude-Session: https://claude.ai/code/session_fromcommit' } }])
    if (/^\/repos\/me\/plain\//.test(req.url)) return json(200, { workflow_runs: [] })
    if (got.limit) return json(403, { message: 'rate limit' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) })
    if (/^\/repos\/me\/secret\//.test(req.url) && !auth) return json(404, { message: 'Not Found' })
    if (!/^\/repos\/me\//.test(req.url)) return json(404, { message: 'Not Found' })
    const etag = `"${JSON.stringify(got.runs).length}-${got.runs[0]?.status}"`
    if (req.headers['if-none-match'] === etag) { got.unchanged++; res.writeHead(304); return res.end() }
    json(200, { workflow_runs: got.runs }, { etag })
  })
  return { url: `http://127.0.0.1:${await listen(server)}`, got, server, TOKEN }
}
