// Starts the built server the same way as DeskThing (a worker thread) and checks it on this OS.
// Run `npm run build` first. It does not press keys, lock, or sleep.
import { Worker } from 'node:worker_threads'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import http from 'node:http'

const cfgFile = join(mkdtempSync(join(tmpdir(), 'cp-test-')), 'sub', 'config.json')
const w = new Worker(resolve('dist/server/index.js'), { env: { ...process.env, CONTROL_PANEL_CONFIG: cfgFile }, stdout: true })
let log = ''
w.stdout.on('data', (d) => { log += d })
const got = []
w.on('message', (m) => { const p = m?.payload?.payload; if (p?.type?.startsWith?.('cp-')) got.push(p) })
w.on('error', (e) => { console.error(e); process.exit(1) })
const until = async (fn, what, ms = 25000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const v = fn(); if (v) return v }
  throw new Error(`Timeout: ${what}\n${log}`)
}
const say = (type, payload) => w.postMessage({ type: 'data', payload: { type, payload } })
const ok = (name) => console.log('ok  ', name)

w.postMessage({ type: 'start' })
const url = (await until(() => /editor: (\S+)/.exec(log), 'editor start'))[1]
const call = (method, path, body, headers = { 'x-control-panel': '1' }) => fetch(url + path, { method, headers, body: body && JSON.stringify(body) })
ok('server starts')

say('cp-hello', { full: true })
const cfg = (await until(() => got.find((m) => m.type === 'cp-config'), 'config')).payload
assert.equal(cfg.pages.length, 4)
ok('client gets the config')

const st = (await until(() => got.find((m) => m.type === 'cp-state' && m.payload.sys.cpu !== null && m.payload.sys.ram > 0 && m.payload.sys.rx !== null), 'sensors')).payload
ok('sensors: ' + JSON.stringify(st.sys))

const s = await (await call('GET', '/api/state')).json()
ok('audio: ' + JSON.stringify(s.audio))
if (process.env.REQUIRE_HELPER || process.platform === 'win32') {
  const r = await (await call('POST', '/api/test', { type: 'output', device: 'next' })).json()
  // A computer without a sound card gives this message. A broken helper gives a different one.
  assert.ok(r.message || r.error === 'No audio outputs found', r.error)
  ok('audio helper answers: ' + (r.message || r.error))
}

assert.equal((await call('GET', '/api/state', undefined, {})).status, 403)
const evil = await new Promise((r) => http.get(url + '/', { headers: { host: 'evil.example' } }, (x) => r(x.statusCode)))
assert.equal(evil, 403)
ok('other web pages are blocked')

const programs = await (await call('GET', '/api/programs')).json()
assert.ok(Array.isArray(programs), JSON.stringify(programs))
if (process.platform !== 'linux') assert.ok(programs.length > 3, 'no programs found')
ok(`programs: ${programs.length}, for example ${programs.slice(0, 3).map((p) => p.target).join(' | ')}`)

if (process.platform === 'linux') {
  const d = mkdtempSync(join(tmpdir(), 'cp-flags-'))
  writeFileSync(join(d, 'show'), `#!/bin/sh\nfor a in "$@"; do printf '[%s]' "$a"; done > ${d}/out\n`, { mode: 0o755 })
  writeFileSync(join(d, 'x.desktop'), `[Desktop Entry]\nType=Application\nName=Show\nExec="${d}/show" --own %U\n`)
  const r = await (await call('POST', '/api/test', { type: 'launch', target: join(d, 'x.desktop'), name: 'Show', args: '--profile "My Work"' })).json()
  assert.ok(r.message, r.error)
  assert.equal(readFileSync(join(d, 'out'), 'utf8'), '[--own][--profile][My Work]')
  ok('a program starts with flags')
}

cfg.pages[0].name = 'Renamed'
cfg.pages[1].tiles = [
  { id: 'bad', slot: 0, label: 'Bad', icon: 'x', color: '#ffffff', action: { type: 'command', command: 'exit 3' } },
  { id: 'dup', slot: 0, label: 'Same slot', icon: 'x', color: '#ffffff', action: { type: 'nowplaying' } }
]
got.length = 0
const saved = await (await call('PUT', '/api/config', cfg)).json()
assert.equal(saved.pages[1].tiles.length, 1)
await until(() => got.find((m) => m.type === 'cp-config' && m.payload.pages[0].name === 'Renamed'), 'config push')
assert.equal(JSON.parse(readFileSync(cfgFile, 'utf8')).pages[0].name, 'Renamed')
assert.equal((await call('PUT', '/api/config', { nope: 1 })).status, 400)
ok('config saves and goes to the client')

say('cp-press', { id: 'bad' })
await until(() => got.find((m) => m.type === 'cp-toast' && m.payload.error), 'error message')
ok('a failed button shows a message')

w.postMessage({ type: 'stop' })
await new Promise((r) => setTimeout(r, 500))
await assert.rejects(call('GET', '/'))
ok('stop closes the editor')
await w.terminate()
process.exit(0)
