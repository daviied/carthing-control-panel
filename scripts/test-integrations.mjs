// Tests the cameras and the prices with fake servers. It needs no console and no Internet.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeUnifi, fakeYahoo } from './fake-services.mjs'

const dir = mkdtempSync(join(tmpdir(), 'cp-int-'))
const yahoo = await fakeYahoo()
Object.assign(process.env, { CONTROL_PANEL_CONFIG: join(dir, 'config.json'), CONTROL_PANEL_YAHOO_URL: yahoo.url })
await build({ stdin: { contents: "export { Core } from './server/core'; export { createIdentity } from './desktop/identity'; export { readQuote, symbolsOf } from './server/stocks'", resolveDir: '.', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: join(dir, 'core.cjs'), loader: { '.html': 'text', '.svg': 'text' }, logLevel: 'error' })
const { Core, createIdentity } = createRequire(import.meta.url)(join(dir, 'core.cjs'))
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
  const ptz = async (p) => { const c = unifi.got.moves.length; core.receive('cp-ptz', { id: 'cam1', ...p }); return until(() => unifi.got.moves[c], JSON.stringify(p)) }
  const settle = () => until(() => !core.protect.moving.size, 'move')
  assert.deepEqual(await ptz({ op: 'move', x: 1, y: 0 }), { type: 'relative', payload: { panPos: 587, tiltPos: 0, panSpeed: 10, tiltSpeed: 10, scale: 0 } }); await settle()
  assert.equal((await ptz({ op: 'move', x: 0, y: -1 })).payload.tiltPos, -540); await settle()
  assert.equal((await ptz({ op: 'zoom', in: true })).payload.zoomPos, 25); await settle()
  assert.equal((await ptz({ op: 'move', x: -1, y: 0 })).payload.panPos, -469); await settle()
  await protect({ op: 'flip', x: true, y: false })
  assert.equal((await ptz({ op: 'move', x: -1, y: 0 })).payload.panPos, 469); await settle()
  assert.equal(await ptz({ op: 'goto', slot: 1 }), '/cam1/ptz/goto/1')
  assert.equal(await ptz({ op: 'goto', slot: -1 }), '/cam1/ptz/goto/-1')
  const before = unifi.got.moves.length
  for (let i = 0; i < 20; i++) core.receive('cp-ptz', { id: 'cam1', op: 'move', x: 1, y: 0 })
  await settle(); assert.equal(unifi.got.moves.length, before + 1)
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
  assert.equal((await protect({ op: 'remove' })).state, 'off'); assert.throws(() => readFileSync(file)); ok('removes the connection')
} catch (e) { console.error(e); process.exitCode = 1 }
core.stop(); unifi.server.closeAllConnections(); unifi.server.close(); yahoo.server.closeAllConnections(); yahoo.server.close()
setTimeout(() => process.exit(), 300)
