// Runs the desktop app with a simulated Car Thing (a fake adb) and checks the connection.
// Use: xvfb-run -a node scripts/test-desktop.mjs [path of the app]
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'

const app = process.argv[2] || 'node_modules/electron/dist/electron'
const dir = mkdtempSync(join(tmpdir(), 'cp-desk-'))
const f = (n) => join(dir, n)
writeFileSync(f('adb'), `#!/bin/sh
D='${dir}'
[ "$1" = devices ] && { echo 'List of devices attached'; [ -f $D/plugged ] && printf 'CAR\\tdevice\\nPHONE\\tdevice\\n'; exit 0; }
echo "$*" >> $D/log
[ "$2" = PHONE ] && exit 0
case "$*" in
  *' push '*) cp "$4/index.html" $D/page.html ;;
  *'mount --bind'*) echo MOUNTED ;;
  *'echo yes'*) echo yes ;;
esac
`)
chmodSync(f('adb'), 0o755)
const log = () => (existsSync(f('log')) ? readFileSync(f('log'), 'utf8') : '')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn(); if (v) return v }
  throw new Error(`Timeout: ${what}\n${out}\n${log()}`)
}
const ok = (t) => console.log('ok  ', t)
let out = ''
const args = [...(process.argv[2] ? [] : ['dist-desktop/app']), '--no-sandbox', '--hidden']
const child = spawn(app, args, { env: { ...process.env, NODE_OPTIONS: '', HOME: dir, XDG_CONFIG_HOME: f('config'), CONTROL_PANEL_ADB: f('adb'), CONTROL_PANEL_CONFIG: f('config.json') } })
child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
let ended = false
child.on('exit', () => { ended = true })
try {
  const url = (await until(() => /editor: (\S+)/.exec(out), 'app start'))[1]
  const device = async (body) => (await fetch(url + '/api/device', { headers: { 'x-control-panel': '1' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json()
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
  assert.ok(existsSync(f('config/autostart/carthing-control-panel.desktop')))
  assert.equal((await device({ autostart: false })).autostart, false); ok('start at login')

  rmSync(f('plugged')); await state('waiting'); writeFileSync(f('plugged'), ''); await state('ready'); ok('disconnect and connect again')
  copyFileSync(execFileSync('sh', ['-c', 'command -v sleep']).toString().trim(), f('deskthing')); chmodSync(f('deskthing'), 0o755)
  const other = spawn(f('deskthing'), ['60']); await state('deskthing'); other.kill(); await state('ready'); ok('waits while DeskThing runs')

  ws.close(); child.kill('SIGTERM'); await until(() => ended, 'quit', 9000)
  assert.match(log().trim().split('\n').pop(), /umount -l .* supervisorctl restart chromium/); ok('quit gives the Car Thing back')
  process.exit(0)
} catch (e) { console.error(e); child.kill('SIGKILL'); process.exit(1) }
