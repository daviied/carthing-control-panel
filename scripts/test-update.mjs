// Updates an installed app from a fake GitHub server.
// Use: node scripts/test-update.mjs <app> <file of version 99.0.0> <command that gives the installed version>
// On Ubuntu, a fake pkexec runs sudo, because a test has no password window.
import { spawn, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import assert from 'node:assert/strict'

const [, , app, file, versionCommand] = process.argv
const win = process.platform === 'win32', dir = mkdtempSync(join(tmpdir(), 'cp-upd-')), key = 'github_pat_' + 'x'.repeat(30)
const data = readFileSync(file), good = 'sha256:' + createHash('sha256').update(data).digest('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ok = (t) => console.log('ok  ', t)
let digest = 'sha256:' + '0'.repeat(64), version = '0.0.1', downloads = 0
const server = createServer((q, r) => {
  if (q.headers.authorization !== `Bearer ${key}`) { r.writeHead(404); return r.end('{}') }
  if (q.url === '/repo/releases/latest') return r.end(JSON.stringify({ tag_name: `v${version}`, assets: [{ name: win ? 'a-setup.exe' : 'a-amd64.deb', digest, url: `${api}/releases/assets/1` }] }))
  downloads++; r.writeHead(200, { 'content-length': data.length }); r.end(data)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const api = `http://127.0.0.1:${server.address().port}/repo`
if (!win) { writeFileSync(join(dir, 'pkexec'), '#!/bin/sh\n[ -f "$0.cancel" ] && exit 126\nexec sudo "$@"\n'); chmodSync(join(dir, 'pkexec'), 0o755) }
let out = ''
const child = spawn(app, ['--no-sandbox', '--hidden', ...(win ? [] : [`--user-data-dir=${join(dir, 'data')}`])], { env: { ...process.env, ...(win ? {} : { PATH: dir + delimiter + process.env.PATH }), NODE_OPTIONS: '', HOME: dir, XDG_CONFIG_HOME: join(dir, 'c'), CONTROL_PANEL_CONFIG: join(dir, 'x.json'), CONTROL_PANEL_ADB: 'none', CONTROL_PANEL_UPDATE_URL: api } })
child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
let ended = false
child.on('exit', () => { ended = true })
const until = async (fn, what, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await Promise.resolve(fn()).catch(() => null); if (v) return v } throw new Error(`Timeout: ${what}\n${out}`) }
const run = (c) => { try { return execSync(c, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' } }
try {
  let url = (await until(() => /editor: (\S+)/.exec(out), 'start'))[1]
  const device = async (body) => { const d = await (await fetch(url + '/api/device', { headers: { 'x-control-panel': '1' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })).json(); assert.ok(!d.error, d.error); return d }
  const state = (s) => until(async () => { const u = (await device()).update; return u.state === s && u }, s)
  await device({ update: { auto: false, op: 'check' } }); assert.equal((await state('error')).needsKey, true); ok('a private repository asks for a key')
  await device({ update: { key } }); const u = await state('current'); assert.ok(u.hasKey && !JSON.stringify(u).includes(key)); ok('no update: the key works and stays secret')
  version = '99.0.0'; await device({ update: { op: 'check' } }); assert.equal((await state('available')).version, version); assert.equal(downloads, 0); ok('finds a new version, and waits when automatic updates are off')
  await device({ update: { op: 'install' } }); assert.match((await state('error')).message, /damaged/); ok('does not install a damaged file')
  digest = good; await device({ update: { auto: true, op: 'check' } }); await state('ready'); ok('automatic updates download the file')
  if (!win) {
    writeFileSync(join(dir, 'pkexec.cancel'), ''); await device({ update: { op: 'install' } })
    await until(async () => /password/.test((await device()).update.message), 'cancel'); execSync(`rm '${join(dir, 'pkexec.cancel')}'`); ok('a closed password window changes nothing')
  }
  await device({ update: { op: 'install' } }).catch(() => {})
  await until(() => ended, 'app stops', 90000)
  await until(() => run(versionCommand).includes('99.0.0'), 'new version', 90000); ok('the new version is installed')
  const again = await until(async () => { for (let p = 8899; p < 8903; p++) { url = `http://localhost:${p}`; const d = await device().catch(() => null); if (d?.version) return d } }, 'new app starts', 60000)
  if (process.env.REQUIRE_VERSION) assert.equal(again.version, '99.0.0')
  ok(`the app starts again: ${again.version}`)
  run(win ? `taskkill /F /IM ${basename(app)}` : `pkill -f 'user-data-dir=${dir}'`)
  process.exit(0)
} catch (e) { console.error(e); if (win) console.log(run('powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object Name -match \'setup|carthing|cmd.exe\' | Select-Object -ExpandProperty CommandLine"')); child.kill('SIGKILL'); process.exit(1) }
