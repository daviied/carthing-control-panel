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
      if (req.method === 'POST' && req.headers['x-csrf-token'] !== 'csrf' + got.logins) { got.noToken++; return json(403, {}) }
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
