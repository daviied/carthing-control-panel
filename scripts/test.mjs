// Starts the built server the same way as DeskThing (a worker thread) and checks it on this OS.
// Run `npm run build` first. It does not press keys, lock, or sleep.
import { Worker } from 'node:worker_threads'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import http from 'node:http'

const cfgFile = join(mkdtempSync(join(tmpdir(), 'cp-test-')), 'config.json')
const old = (id, slot, action) => ({ id, slot, label: id, icon: 'x', color: '#4cd787', action })
writeFileSync(cfgFile, JSON.stringify({ version: 1, dialStep: 3, pages: [{ id: 'p1', name: 'Old', kind: 'grid', tiles: [old('vol', 0, { type: 'volume', target: 'app:Firefox' }), old('mac', 1, { type: 'macro', steps: [{ type: 'hotkey', keys: 'ctrl+c' }, { type: 'delay', ms: 5 }] }), old('cpu', 2, { type: 'monitor', metric: 'cpu' }), old('mute', 3, { type: 'mute', target: 'mic' })] }, { name: 'B' }, { name: 'C', kind: 'mixer' }, { name: 'D' }] }))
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
const until2 = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)) } throw new Error(`Timeout: ${what}`) }
const say = (type, payload) => w.postMessage({ type: 'data', payload: { type, payload } })
const ok = (name) => console.log('ok  ', name)

w.postMessage({ type: 'start' })
const url = (await until(() => /editor: (\S+)/.exec(log), 'editor start'))[1]
const call = (method, path, body, headers = { 'x-control-panel': '1' }) => fetch(url + path, { method, headers, body: body && JSON.stringify(body) })
ok('server starts')

say('cp-hello', { full: true })
const cfg = (await until(() => got.find((m) => m.type === 'cp-config'), 'config')).payload
assert.equal(cfg.pages.length, 4)
const [vol, mac, cpu, mute] = cfg.pages[0].tiles
assert.deepEqual([vol.show, vol.steps], ['volume:Firefox', [[{ type: 'dial', target: 'app:Firefox' }]]])
assert.equal(mac.steps[0].length, 2); assert.equal(cpu.show, 'cpu'); assert.deepEqual(mute.rules, [{ name: 'mic_muted', op: 'is', value: 'yes', fill: true }])
assert.equal(JSON.parse(readFileSync(cfgFile + '.v1', 'utf8')).version, 1)
ok('client gets the config, and old buttons convert')
{
  const pages = (...keys) => keys.map((k, i) => ({ id: 'k' + i, name: 'P' + i, kind: 'grid', tiles: [], ...(k ? { keys: k } : {}) }))
  const put = async (...k) => { await call('PUT', '/api/config', { ...cfg, pages: pages(...k) }); return (await (await call('GET', '/api/state')).json()).config.pages.map((p) => p.keys || '') }
  assert.deepEqual(await put('', '', '12', '', '', '', '12', 'x9'), ['', '', '12', '', '', '23', '34', '13'])
  assert.deepEqual(await put('12', '34'), ['', '34'])
  await call('PUT', '/api/config', cfg); ok('each page has its own top button or pair of buttons')
}

const st = (await until(() => got.find((m) => m.type === 'cp-state' && m.payload.sys.cpu !== null && m.payload.sys.ram > 0 && m.payload.sys.rx !== null), 'sensors')).payload
ok('sensors: ' + JSON.stringify(st.sys))

const s = await (await call('GET', '/api/state')).json()
ok('audio: ' + JSON.stringify(s.audio))
if (process.env.REQUIRE_HELPER || process.platform === 'win32') {
  const r = await (await call('POST', '/api/test', { actions: [{ type: 'output', device: 'next' }] })).json()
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
  const r = await (await call('POST', '/api/test', { actions: [{ type: 'launch', target: join(d, 'x.desktop'), name: 'Show', args: '--profile "My Work"' }] })).json()
  assert.ok(r.message, r.error)
  assert.equal(readFileSync(join(d, 'out'), 'utf8'), '[--own][--profile][My Work]')
  ok('a program starts with flags')
}

cfg.pages[0].name = 'Renamed'
cfg.pages[1].tiles = [
  { id: 'bad', slot: 0, label: 'Bad', icon: 'x', color: '#ffffff', steps: [[{ type: 'command', command: 'exit 3' }]] },
  { id: 'dup', slot: 0, label: 'Same slot', icon: 'x', color: '#ffffff', show: 'song', steps: [[]] }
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

// A button that shows one thing and does a different thing
const clean = saved
clean.pages[1].tiles = [{ id: 'multi', slot: 0, label: 'n=$(my:n) s=$(step) $(nothing)', icon: 'none', color: '#ffffff', show: 'result', command: 'echo hello', every: 1,
  steps: [[{ type: 'setvar', name: 'n', mode: 'add', value: '2' }, { type: 'delay', ms: 10 }, { type: 'page', page: 'next' }], [{ type: 'setvar', name: 'n', mode: 'set', value: 'two' }]],
  hold: [{ type: 'setvar', name: 'flag', mode: 'toggle' }],
  rules: [{ name: 'my:n', op: 'above', value: '1', color: '#111111', fill: true }, { name: 'my:flag', op: 'is', value: 'YES', label: 'Flag', icon: 'star' }] }]
await call('PUT', '/api/config', clean)
const look = async () => (await (await call('GET', '/api/live')).json()).multi
const lookIs = async (want, what) => { let v; for (let i = 0; i < 60; i++) { v = await look(); if (Object.entries(want).every(([k, x]) => v[k] === x)) return; await new Promise((r) => setTimeout(r, 50)) } assert.fail(`${what}: ${JSON.stringify(v)}`) }
await lookIs({ label: 'n=– s=1 –', value: 'hello', color: '#ffffff', fill: false }, 'start')
ok('a button shows a command output and live text')
say('cp-press', { id: 'multi', from: 'screen1' })
await lookIs({ label: 'n=2 s=2 –', color: '#111111', fill: true }, 'first press')
assert.equal((await until(() => got.find((m) => m.type === 'cp-do'), 'page action')).payload.to, 'screen1')
say('cp-press', { id: 'multi' }); await lookIs({ label: 'n=two s=1 –', fill: false }, 'second press')
say('cp-press', { id: 'multi', hold: true }); await lookIs({ label: 'Flag', icon: 'star' }, 'hold')
ok('steps, hold, variables, and rules')

// Macros: nested, repeated, looped, and a macro that starts itself
const set = (n, mode, value) => ({ type: 'setvar', name: n, mode, value }), macro = (id, mode = 'times', times = 1) => ({ type: 'macro', macro: id, mode, times })
const button = (id, slot, ...a) => ({ id, slot, label: '$(my:c) $(my:l)', icon: 'x', color: '#ffffff', show: '', steps: [a], hold: [], rules: [{ name: 'macro:Loop', op: 'is', value: 'yes', fill: true }] })
clean.macros = [{ id: 'one', name: 'One', actions: [set('c', 'add', '1')] }, { id: 'two', name: 'Two', actions: [macro('one', 'times', 3)] }, { id: 'loop', name: 'Loop', actions: [set('l', 'add', '1'), { type: 'delay', ms: 30 }] },
  { id: 'self', name: 'Self', actions: [macro('self')] }, { id: 'long', name: 'loop', actions: [] }]
clean.pages[1].tiles = [button('multi', 0, macro('two', 'times', 2)), button('lp', 1, macro('loop', 'loop')), button('me', 2, macro('self')), button('stop', 3, { type: 'stopmacros' }), button('slow', 4, { type: 'delay', ms: 20000 }, set('c', 'set', 'bad'))]
assert.equal((await (await call('PUT', '/api/config', clean)).json()).macros[4].name, 'loop 2')
say('cp-press', { id: 'multi' }); await lookIs({ label: '6 –' }, 'nested macros'); ok('macros repeat and use other macros')
const loops = async () => Number((await look()).label.split(' ')[1])
const press = (id) => say('cp-press', { id })
press('lp'); await until2(async () => (await loops()) > 2 && (await look()).fill, 'loop runs')
press('lp'); await lookIs({ fill: false }, 'loop stops'); const n = await loops(); await new Promise((r) => setTimeout(r, 300)); assert.equal(await loops(), n)
press('slow'); press('lp'); await lookIs({ fill: true }, 'loop runs again'); press('stop'); await lookIs({ fill: false }, 'all stop'); ok('a loop runs until the next press, or until "stop all"')
got.length = 0; press('me'); await until(() => got.find((m) => m.type === 'cp-toast' && /starts itself/.test(m.payload.text)), 'self'); ok('a macro that starts itself gives an error')

w.postMessage({ type: 'stop' })
await new Promise((r) => setTimeout(r, 500))
await assert.rejects(call('GET', '/'))
ok('stop closes the editor')
await w.terminate()
process.exit(0)
