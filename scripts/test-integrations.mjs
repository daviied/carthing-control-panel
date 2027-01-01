// Tests the cameras, the prices, and the GitHub builds with fake servers. It needs no console and no Internet.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeGitHub, fakeUnifi, fakeYahoo } from './fake-services.mjs'

const dir = mkdtempSync(join(tmpdir(), 'cp-int-'))
const yahoo = await fakeYahoo(), github = await fakeGitHub()
Object.assign(process.env, { CONTROL_PANEL_CONFIG: join(dir, 'config.json'), CONTROL_PANEL_YAHOO_URL: yahoo.url, CONTROL_PANEL_GITHUB_URL: github.url })
await build({ stdin: { contents: "export { Core } from './server/core'; export { createIdentity } from './desktop/identity'; export { readQuote, symbolsOf } from './server/stocks'; export { readRuns } from './server/github'", resolveDir: '.', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'core.cjs'), loader: { '.html': 'text', '.svg': 'text' }, logLevel: 'error' })
const { Core, createIdentity, readRuns } = createRequire(import.meta.url)(join(dir, 'core.cjs'))
const unifi = await fakeUnifi(createIdentity(), Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9])), host = `127.0.0.1:${unifi.port}`

let sent = []
const send = (type, payload) => sent.push({ type, payload: structuredClone(payload) })
let core = new Core({ send })
await core.start()
const ok = (t) => console.log('ok  ', t)
const until = async (fn, what) => { for (let i = 0; i < 160; i++) { const x = await fn(); if (x) return x; await new Promise((r) => setTimeout(r, 50)) } throw new Error('Timeout: ' + what) }
const of = (type) => sent.filter((m) => m.type === type).map((m) => m.payload)
const api = async (method, path, body) => { const r = await fetch(`${core.editor.url}/api/${path}`, { method, headers: { 'x-control-panel': '1' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json() } }
const protect = async (c) => (await api('POST', 'protect', c)).data

try {
  // ---- cameras
  assert.equal((await api('GET', 'protect')).data.state, 'off')
  assert.match((await protect({ op: 'connect', host: 'a b', user: 'x', password: 'y' })).error, /not an address/)
  let s = await protect({ op: 'connect', host, user: 'panel', password: 'wrong' })
  assert.match(s.message, /refused/)
  const tries = unifi.got.logins
  core.receive('cp-hello', { full: true }); core.protect.lastRead = 0; core.receive('cp-hello', {})
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(unifi.got.logins, tries); ok('a wrong password gives a message, and the app does not try it again')
  s = await protect({ op: 'connect', host: `https://${host}/`, user: 'panel', password: 'secret-pw' })
  assert.deepEqual(s.cameras, [{ id: 'cam1', name: 'Driveway', online: true, ptz: true }, { id: 'cam2', name: 'Garden', online: true, ptz: false }, { id: 'cam3', name: 'Old', online: false, ptz: false }])
  const file = join(dir, 'protect.json')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!JSON.stringify([s, (await api('GET', 'state')).data, sent]).includes('secret-pw')); ok('finds the cameras, and the password stays secret')
  assert.match((await protect({ op: 'connect', host: '127.0.0.1:1', user: 'panel', password: '' })).error, /password/); ok('a saved password does not go to a different address')

  sent = []; core.receive('cp-cam-get', { id: 'cam2', size: 'large' })
  assert.match((await until(() => of('cp-cam-pic')[0], 'picture')).data, /^data:image\/jpeg;base64,/)
  assert.match(unifi.got.last, /w=640&h=360/); ok('shows a picture')
  sent = []; core.receive('cp-cam-get', { id: '../../users', size: 'large' })
  assert.match((await until(() => of('cp-cam-pic')[0], 'error')).error, /does not exist/); ok('accepts only cameras from the list')
  const n = unifi.got.logins
  unifi.expire(); sent = []; core.receive('cp-cam-get', { id: 'cam2' })
  assert.ok((await until(() => of('cp-cam-pic')[0], 'picture')).data); assert.equal(unifi.got.logins, n + 1); ok('signs in again after the session ends')

  core.receive('cp-cam-open', { id: 'cam1' })
  assert.deepEqual((await until(() => of('cp-cam-presets')[0], 'presets')).presets, [{ slot: 0, name: 'Gate' }, { slot: 1, name: 'Front door' }])
  const say = (p) => core.receive('cp-ptz', { id: 'cam1', ...p }), pause = (ms) => new Promise((r) => setTimeout(r, ms))
  // Sends one press, and returns the commands that the console got. The last one must be a stop.
  const press = async (p, ms = 50) => {
    const from = unifi.got.moves.length
    say(p); await pause(ms); say({ op: 'stop' })
    await until(() => !core.protect.motors.size, 'stop')
    const list = unifi.got.moves.slice(from).map((m) => { assert.equal(m.type, 'continuous'); return m.payload })
    assert.deepEqual(list.pop(), { x: 0, y: 0, z: 0 })
    return list
  }
  assert.deepEqual(await press({ op: 'move', x: 1, y: 0 }), [{ x: 350, y: 0, z: 0 }])
  assert.deepEqual(await press({ op: 'move', x: 0, y: -1 }), [{ x: 0, y: -350, z: 0 }])
  assert.deepEqual(await press({ op: 'zoom', in: true }), [{ x: 0, y: 0, z: 500 }])
  assert.deepEqual(await press({ op: 'zoom', in: false }), [{ x: 0, y: 0, z: -500 }])
  await protect({ op: 'flip', x: true, y: false })
  assert.equal((await press({ op: 'move', x: -1, y: 0 }))[0].x, 350)
  const from = unifi.got.moves.length
  for (let i = 0; i < 3; i++) { say({ op: 'move', x: 0, y: 1 }); await pause(20); say({ op: 'stop' }); await pause(212) }
  await until(() => !core.protect.motors.size, 'stop'); assert.equal(unifi.got.moves.slice(from).filter((m) => m.payload.y === 350).length, 3)
  // The connection to the screen stops during a hold.
  const lost = Date.now(); say({ op: 'move', x: 1, y: 0 }); await until(() => core.protect.motors.size, 'move'); await until(() => !core.protect.motors.size, 'safety stop')
  assert.ok(Date.now() - lost < 2000); assert.deepEqual(unifi.got.moves.at(-1).payload, { x: 0, y: 0, z: 0 }); ok('the camera stops when the screen is silent')
  for (const slot of [1, -1]) { say({ op: 'goto', slot }); await until(() => unifi.got.moves.at(-1) === `/cam1/ptz/goto/${slot}`, 'preset') }
  sent = []; core.receive('cp-ptz', { id: 'cam2', op: 'move', x: 1 }); assert.match((await until(() => of('cp-toast')[0], 'toast')).text, /cannot move/)
  assert.equal(unifi.got.noToken, 0); ok('pan, tilt, zoom, home, presets, and reverse')

  // A new start uses the saved connection. A different certificate stops it before the password goes out.
  core.stop(); core = new Core({ send }); await core.start(); core.receive('cp-hello', { full: true })
  await until(async () => (await api('GET', 'protect')).data.state === 'ready', 'saved connection'); ok('connects again after a restart')
  core.stop(); unifi.setCert(createIdentity()); unifi.drop()
  const logins = unifi.got.logins
  core = new Core({ send }); await core.start(); core.receive('cp-hello', { full: true })
  await until(async () => /certificate/.test((await api('GET', 'protect')).data.message), 'certificate'); assert.equal(unifi.got.logins, logins); ok('does not sign in at a console with a different certificate')

  // ---- prices
  const config = (await api('GET', 'state')).data.config
  const tile = async (symbol, slot) => ({ id: 's' + slot, slot, label: `${symbol} $(stock_change:${symbol})`, icon: 'none', color: '#e8eaed', ...(await api('POST', 'preset', { type: 'stock', symbol })).data })
  config.pages[1].tiles = await Promise.all(['AAPL', '^GSPC', 'NOPE'].map(tile)); config.pages[2].kind = 'cameras'
  assert.equal((await api('PUT', 'config', config)).data.pages[2].kind, 'cameras')
  const live = async () => (await api('GET', 'live')).data
  const l = await until(async () => { const x = await live(); return x.s0.value !== '–' && x.s1.value !== '–' && x }, 'prices')
  assert.equal(l.s0.value, '205.00'); assert.equal(l.s0.label, 'AAPL +2.50%'); assert.equal(l.s0.color, '#4cd787'); assert.equal(l.s0.chart.split(' ').length, 77)
  assert.equal(l.s1.value, '5850.00'); assert.equal(l.s1.label, '^GSPC -2.50%'); assert.equal(l.s1.color, '#ff6b5e')
  await until(() => yahoo.got.urls.some((u) => u.includes('NOPE')), 'NOPE'); assert.equal((await live()).s2.value, '–'); ok('shows prices, changes, colors, and charts')
  await new Promise((r) => setTimeout(r, 2500)); assert.equal(yahoo.got.urls.length, 3); ok('asks Yahoo one time each minute for each symbol')
  yahoo.got.limit = true; config.pages[1].tiles.push(await tile('BTC-USD', 3), await tile('MSFT', 4)); await api('PUT', 'config', config)
  await until(() => yahoo.got.urls.length === 4, 'limit'); await new Promise((r) => setTimeout(r, 2500)); assert.equal(yahoo.got.urls.length, 4); assert.equal((await live()).s0.value, '205.00'); ok('stops for a time when Yahoo says "too many requests"')

  // ---- GitHub builds
  {
  const run1 = (workflow_id, status, conclusion = null, head_sha = 'b') => ({ workflow_id, status, conclusion, head_sha, display_title: 'Fix the door' })
  const result = (...workflow_runs) => readRuns({ workflow_runs }).status
  assert.equal(result(), 'No builds'); assert.equal(result(run1(1, 'completed', 'success'), run1(2, 'completed', 'failure')), 'Failed'); assert.equal(result(run1(1, 'completed', 'success'), run1(2, 'in_progress')), 'Running')
  assert.equal(result(run1(1, 'completed', 'success'), run1(1, 'completed', 'failure')), 'Passed', 'the second run of a workflow is the result'); assert.equal(result(run1(1, 'completed', 'success'), run1(1, 'completed', 'failure', 'a')), 'Passed', 'older commits do not count')
  assert.equal(result(run1(1, 'queued')), 'Waiting'); assert.equal(result(run1(1, 'completed', 'cancelled')), 'Cancelled'); assert.equal(result(run1(1, 'completed', 'skipped')), 'Passed'); ok('one result for all workflows of a commit')
  github.got.runs = [run1(1, 'in_progress')]
  const repo = async (name, slot) => ({ id: 'g' + slot, slot, label: '$(build_title:' + name + ')', icon: 'git-branch', color: '#e8eaed', ...(await api('POST', 'preset', { type: 'build', repo: name })).data })
  config.pages[1].tiles = await Promise.all(['me/app@dev/x', 'me/secret'].map(repo)); const first = (await api('PUT', 'config', config)).data.pages[1].tiles[0]
  assert.equal(first.steps[0][0].target, 'https://github.com/me/app'); assert.equal(first.hold[0].target, 'https://github.com/me/app/actions')
  const shown = await until(async () => { const x = await live(); return x.g0.value === 'Running' && x.g1.value === 'No access' && x }, 'builds'); assert.equal(shown.g0.label, 'Fix the door'); assert.equal(shown.g0.color, '#ffb02e')
  assert.ok(github.got.urls.some((u) => u.includes('/me/app/') && u.endsWith('&branch=dev%2Fx'))); const asked = github.got.urls.length; await new Promise((r) => setTimeout(r, 2200)); assert.equal(github.got.urls.length, asked); ok('shows a build, and asks slowly without a token')
  const gh = async (c) => (await api('POST', 'github', c)).data
  assert.match((await gh({ op: 'connect', token: 'x' })).error, /not a GitHub token/); assert.match((await gh({ op: 'connect', token: 'z'.repeat(40) })).error, /does not accept/)
  github.got.runs = [run1(1, 'completed', 'failure')]
  const me = await gh({ op: 'connect', token: github.TOKEN }); assert.equal(me.user, 'tester'); assert.deepEqual(me.repos, ['me/app', 'me/secret']); assert.ok(!JSON.stringify([me, (await api('GET', 'state')).data]).includes(github.TOKEN))
  const redTile = await until(async () => { const x = await live(); return x.g0.value === 'Failed' && x.g1.value === 'Failed' && x.g1 }, 'private build'); assert.equal(redTile.color, '#ff6b5e'); assert.equal(redTile.fill, true)
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'github.json')).mode & 0o777, 0o600); ok('a token shows private repositories, and stays secret')
  github.got.limit = true; await gh({ op: 'connect', token: github.TOKEN }); await until(async () => /too many/.test((await api('GET', 'github')).data.message), 'limit'); const before = github.got.urls.length; await new Promise((r) => setTimeout(r, 2200)); assert.equal(github.got.urls.length, before); assert.equal((await live()).g0.value, 'Failed'); ok('stops for a time when GitHub says "too many requests"')
  assert.equal((await gh({ op: 'remove' })).user, ''); assert.throws(() => readFileSync(join(dir, 'github.json')))
  }
  assert.equal((await protect({ op: 'remove' })).state, 'off'); assert.throws(() => readFileSync(file)); ok('removes the connection')
} catch (e) { console.error(e); process.exitCode = 1 }
core.stop(); unifi.server.closeAllConnections(); unifi.server.close(); yahoo.server.closeAllConnections(); yahoo.server.close(); github.server.closeAllConnections(); github.server.close()
setTimeout(() => process.exit(), 300)
