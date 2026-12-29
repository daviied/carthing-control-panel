// Runs the desktop app with a simulated Car Thing (a fake adb) and checks the connection.
// Use: xvfb-run -a node scripts/test-desktop.mjs [path of the app]
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'

const win = process.platform === 'win32'
const app = process.argv[2] || (win ? 'node_modules/electron/dist/electron.exe' : 'node_modules/electron/dist/electron')
const dir = mkdtempSync(join(tmpdir(), 'cp-desk-'))
const f = (n) => join(dir, n)
writeFileSync(f('adb.mjs'), `
import { appendFileSync, copyFileSync, existsSync } from 'node:fs'
const D = ${JSON.stringify(dir)}, a = process.argv.slice(2), all = a.join(' ')
if (a[0] === 'devices') console.log('List of devices attached' + (existsSync(D + '/plugged') ? '\\nCAR\\tdevice\\nPHONE\\tdevice\\n' : ''))
else if (a[0] !== 'kill-server') {
  appendFileSync(D + '/log', all + '\\n')
  if (a[1] === 'PHONE') process.exit()
  if (a[2] === 'push') copyFileSync(a[3] + '/index.html', D + '/page.html')
  else if (all.includes('mount --bind')) console.log('MOUNTED')
  else if (all.includes('echo yes')) console.log('yes')
}
`)
const log = () => (existsSync(f('log')) ? readFileSync(f('log'), 'utf8') : '')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v }
  throw new Error(`Timeout: ${what}\n${out}\n${log()}`)
}
const ok = (t) => console.log('ok  ', t)
let out = ''
const args = [...(process.argv[2] ? [] : ['dist-desktop/app']), '--no-sandbox', '--hidden']
function launch(name, extra) {
  const home = f(name)
  mkdirSync(home)
  const child = spawn(app, [...args, `--user-data-dir=${join(home, 'data')}`], { env: { ...process.env, NODE_OPTIONS: '', HOME: home, XDG_CONFIG_HOME: join(home, 'config'), CONTROL_PANEL_CONFIG: join(home, 'config.json'), CONTROL_PANEL_LINK_PORT: '18898', ...extra } })
  const c = { child, home, out: '', ended: false }
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { c.out += d; out += `[${name}] ${d}` })
  child.on('exit', () => { c.ended = true })
  return c
}
const deviceOf = (url) => async (body) => (await fetch(url + '/api/device', { headers: { 'x-control-panel': '1' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json()
const guest = launch('guest', { CONTROL_PANEL_ADB: `${process.execPath}|${f('adb.mjs')}` })
const { child } = guest
let host
try {
  const url = (await until(() => /editor: (\S+)/.exec(guest.out), 'app start'))[1]
  const device = deviceOf(url)
  const state = (s) => until(async () => (await device()).state === s, `state ${s}`)
  await state('waiting'); ok('app starts and waits')
  writeFileSync(f('plugged'), ''); await state('ready')
  assert.match(log(), /reverse tcp:8899 tcp:\d+/); assert.match(log(), /supervisorctl restart chromium/); assert.match(log(), /backlight/)
  assert.equal(log().split('\n').filter((l) => l.includes('PHONE')).length, 1); ok('the Car Thing gets the panel, and a phone does not')

  const { token } = JSON.parse(/CONTROL_PANEL=(\{.*?\})/.exec(readFileSync(f('page.html'), 'utf8'))[1])
  const open = (t) => new Promise((resolve) => { const ws = new WebSocket(`${url.replace('http', 'ws')}/screen?token=${t}`); ws.on('open', () => resolve(ws)); ws.on('error', () => resolve(null)) })
  assert.equal(await open('wrong'), null)
  const ws = await open(token); const got = {}
  ws.on('message', (m) => { m = JSON.parse(m); got[m.type] = m.payload })
  ws.send(JSON.stringify({ type: 'cp-hello', payload: { full: true } }))
  await until(() => got['cp-config'] && got['cp-state']?.sys.ram > 0 && 'cp-song' in got, 'data'); ok('the screen gets data, but only with the token')

  assert.equal((await device({ brightness: 30 })).brightness, 30); assert.match(log(), /echo 172 >/); ok('brightness')
  if (win) assert.equal((await device()).autostart, true)
  else assert.ok(existsSync(f('guest/config/autostart/carthing-control-panel.desktop')))
  assert.equal((await device({ autostart: false })).autostart, false); ok('start at login')

  rmSync(f('plugged')); await state('waiting'); writeFileSync(f('plugged'), ''); await state('ready'); ok('disconnect and connect again')
  if (!win) {
    copyFileSync(execFileSync('sh', ['-c', 'command -v sleep']).toString().trim(), f('deskthing')); chmodSync(f('deskthing'), 0o755)
    const other = spawn(f('deskthing'), ['60']); await state('deskthing'); other.kill(); await state('ready'); ok('waits while DeskThing runs')
  }

  // A second app is the other computer.
  host = launch('host', { CONTROL_PANEL_ADB: `${process.execPath}|${f('none.mjs')}` })
  const hostUrl = (await until(() => /editor: (\S+)/.exec(host.out), 'second app start'))[1]
  const other = deviceOf(hostUrl)
  const remote = async (c) => { const d = await c.api({ remote: c.op }); assert.ok(!d.error, d.error); return d.remote }
  const g = (op) => remote({ api: device, op }), hst = (op) => remote({ api: other, op })
  await g({ op: 'pair', address: '127.0.0.1' })
  await until(async () => (await device()).remote.pairing?.error, 'closed host'); ok('a computer is closed to others by default')
  await hst({ op: 'allow', on: true })
  const raw = await new Promise((r) => { const w = new WebSocket('wss://127.0.0.1:18898/link', { rejectUnauthorized: false }); w.on('close', (c) => r(c)); w.on('error', () => r('error')) })
  assert.equal(raw, 4001)
  await g({ op: 'pair', address: '127.0.0.1' })
  let ask = await until(async () => (await other()).remote.pending, 'request')
  await hst({ op: 'answer', ok: false, code: ask.code })
  await until(async () => (await device()).remote.pairing?.error, 'reject'); assert.equal((await device()).remote.hosts.length, 0)
  assert.equal((await other()).remote.guests.length, 0); ok('a rejected computer gets nothing')

  await g({ op: 'pair', address: '127.0.0.1' })
  ask = await until(async () => (await other()).remote.pending, 'request')
  assert.match(ask.code, /^\d{3} \d{3}$/); assert.equal((await until(async () => (await device()).remote.pairing, 'code')).code, ask.code)
  await hst({ op: 'answer', ok: true, code: ask.code })
  await until(async () => (await device()).remote.online, 'link'); ok('two computers connect with the same code')

  const call = (u, method, path, body) => fetch(u + path, { method, headers: { 'x-control-panel': '1' }, body: body && JSON.stringify(body) }).then((r) => r.json())
  const setName = async (u, name, file) => {
    const { config } = await call(u, 'GET', '/api/state')
    config.pages[0].name = name
    config.pages[0].tiles = [{ id: 'go', slot: 0, label: 'Go', icon: 'x', color: '#ffffff', steps: [[{ type: 'command', command: `echo ${name}> "${f(file)}"` }]] }]
    await call(u, 'PUT', '/api/config', config)
  }
  await setName(url, 'GUEST', 'ran-guest'); await setName(hostUrl, 'HOST', 'ran-host')
  const car = async () => {
    const w = await open(token), seen = {}
    w.on('message', (m) => { m = JSON.parse(m); seen[m.type] = m.payload })
    w.send(JSON.stringify({ type: 'cp-hello', payload: { full: true } }))
    return { w, seen, page: () => seen['cp-config']?.pages[0].name }
  }
  let c = await car(); await until(() => c.page() === 'HOST', 'host page')
  c.w.send(JSON.stringify({ type: 'cp-press', payload: { id: 'go' } }))
  await until(() => existsSync(f('ran-host')), 'command on the host'); assert.ok(!existsSync(f('ran-guest'))); ok('the Car Thing shows and controls the other computer')
  await setName(hostUrl, 'HOST2', 'ran-host'); await until(() => c.page() === 'HOST2', 'live change'); ok('editor changes on the other computer show immediately')

  await hst({ op: 'allow', on: false }); await until(() => /Waiting for/.test(c.seen['cp-link'] || ''), 'waiting text')
  await hst({ op: 'allow', on: true }); await until(async () => (await device()).remote.online, 'link again'); ok('connects again after a lost connection')
  await hst({ op: 'remove-guest', id: (await other()).remote.guests[0].id })
  await until(async () => /does not accept/.test((await (async () => { const x = await car(); await sleep(300); x.w.close(); return x })()).seen['cp-link'] || ''), 'removed'); ok('a removed computer has no access')
  await g({ op: 'use', id: '' }); c = await car(); await until(() => c.page() === 'GUEST', 'own page'); c.w.close(); ok('the Car Thing goes back to its own computer')
  host.child.kill()

  ws.close(); child.kill('SIGTERM'); await until(() => guest.ended, 'quit', 9000)
  if (!win) assert.match(log().trim().split('\n').pop(), /umount -l .* supervisorctl restart chromium/)
  if (!win) ok('quit gives the Car Thing back')
  process.exit(0)
} catch (e) { console.error(e); host?.child.kill('SIGKILL'); child.kill('SIGKILL'); process.exit(1) }
