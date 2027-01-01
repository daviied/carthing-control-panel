// Shows a window with a video, and checks that the app copies only the video. On Linux it needs a window manager.
// Use: node scripts/test-video.mjs [path of the app]
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'

const electron = createRequire(import.meta.url)('electron'), app = process.argv[2] || electron
const dir = mkdtempSync(join(tmpdir(), 'cp-video-')), f = (n) => join(dir, n), ok = (t) => console.log('ok  ', t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let out = ''
const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v } throw new Error(`Timeout: ${what}\n${out}`) }

await build({ stdin: { contents: "export { rank } from './desktop/video'", resolveDir: '.', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', outfile: f('rank.cjs'), external: ['electron'], logLevel: 'error' })
writeFileSync(f('package.json'), '{}')
createRequire(import.meta.url)('node:module')._load = ((load) => function (n, ...a) { return n === 'electron' ? {} : load.call(this, n, ...a) })(createRequire(import.meta.url)('node:module')._load)
const { rank } = createRequire(import.meta.url)(f('rank.cjs')), names = (l, t) => { const r = rank(l.map((name) => ({ name })), t); return [r.list[0].name, r.sure] }
assert.deepEqual(names(['Mail', 'Big Cat Film - YouTube - Firefox', 'Notes'], 'Big  cat film'), ['Big Cat Film - YouTube - Firefox', true])
assert.deepEqual(names(['Big Cat Film - YouTube', 'Picture in picture'], 'Big Cat Film'), ['Picture in picture', true])
assert.deepEqual(names(['Mail', 'Other - YouTube'], ''), ['Other - YouTube', false])
assert.equal(names(['Cats - A', 'Cats - B'], 'Cats')[1], false); ok('selects the correct window, and asks when it is not sure')

writeFileSync(f('main.cjs'), `const { app, BrowserWindow } = require('electron')
app.setPath('userData', ${JSON.stringify(f('player'))})
app.whenReady().then(() => { const w = new BrowserWindow({ width: 1000, height: 800, webPreferences: { backgroundThrottling: false } }); w.setMenu(null); w.loadFile(${JSON.stringify(resolve('scripts/video-page.html'))}) })`)
const env = { ...process.env, NODE_OPTIONS: '', HOME: dir, XDG_CONFIG_HOME: f('config'), CONTROL_PANEL_CONFIG: f('config.json'), CONTROL_PANEL_ADB: 'none', XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: '' }
const shown = spawn(electron, [f('main.cjs'), '--no-sandbox'], { env, stdio: 'ignore' })
const data = f('data')
mkdirSync(data)
writeFileSync(join(data, 'settings.json'), '{"token":"tok","firstRun":false}')
const child = spawn(app, [...(process.argv[2] ? [] : ['dist-desktop/app']), '--no-sandbox', '--hidden', `--user-data-dir=${data}`], { env })
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d })

// Width and height of a JPEG picture
const sizeOf = (b) => { for (let i = 2; i < b.length;) { const m = b[i + 1]; if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + b.readUInt16BE(i + 2) } }
try {
  const url = (await until(() => /editor: (\S+)/.exec(out), 'app start'))[1]
  const ws = new WebSocket(`${url.replace('http', 'ws')}/screen?token=tok`), frames = []
  let state = {}, answer = true
  const say = (op, more = {}) => ws.send(JSON.stringify({ type: 'cp-video', payload: { op, ...more } }))
  ws.on('message', (d, binary) => {
    if (binary) { frames.push({ at: Date.now(), size: sizeOf(d), d }); if (answer) say('ack'); return }
    const m = JSON.parse(d)
    if (m.type === 'cp-video') state = m.payload
  })
  await until(() => ws.readyState === 1, 'screen')
  const keep = setInterval(() => say('keep'), 3000)
  const clip = await until(async () => { say('list'); await until(() => state.state === 'list' || state.state === 'off', 'list'); const w = state.windows?.find((x) => /Test clip/.test(x.name)); if (!w) await sleep(500); return w }, 'the video window in the list')
  assert.match(clip.image, /^data:image\/jpeg/); assert.ok(!state.windows.some((w) => /Control Panel/.test(w.name))); ok('lists the windows')
  say('use', { id: 'window:1:0' }); await sleep(200); assert.equal(state.state, 'list')
  say('use', { id: clip.id })
  await until(() => state.state === 'on' && frames.length > 2, 'pictures'); ok(`copies the window: ${frames[0].size.join(' x ')}`)
  const video = await until(() => { const [w, h] = frames.at(-1).size; return w === 800 && Math.abs(h - 450) < 14 && frames.at(-1) }, 'only the video')
  await sleep(6000); assert.ok(Math.abs(frames.at(-1).size[1] - 450) < 14, String(frames.at(-1).size)); ok(`finds the video in the page: ${frames.at(-1).size.join(' x ')}`)
  if (process.env.SAVE) writeFileSync(process.env.SAVE, frames.at(-1).d)
  const n = frames.length; await sleep(3000); const fps = (frames.length - n) / 3
  console.log(`     ${fps.toFixed(1)} pictures each second, ${Math.round(video.d.length / 1024)} KB`); assert.ok(fps > 5)
  say('rate', { rate: 60 }); await until(() => state.rate === 60 && frames.at(-1).size[0] === 640, '60 pictures each second'); await sleep(500)
  const m = frames.length; await sleep(3000); console.log(`     limit 60: ${((frames.length - m) / 3).toFixed(1)} pictures each second`); assert.ok((frames.length - m) / 3 > 8)
  say('rate', { rate: 20 }); await until(() => state.rate === 20 && frames.at(-1).size[0] === 800, '20'); ok('changes the speed')
  say('whole', { on: true }); await until(() => frames.at(-1).size[1] === 480, 'whole window'); assert.equal(state.whole, true); ok('shows the whole window')
  answer = false; await sleep(300); const k = frames.length; await sleep(1500); assert.ok(frames.length - k <= 3, `${frames.length - k} pictures`); ok('waits for a slow screen')
  clearInterval(keep); const t = Date.now(); await until(() => state.state === 'off', 'stop', 20000); assert.ok(Date.now() - t > 8000)
  const e = frames.length; await sleep(500); assert.equal(frames.length, e); ok('stops when the screen does not ask for it')
  ws.close()
} catch (e) { console.error(e); process.exitCode = 1 }
for (const c of [shown, child]) c.kill()
setTimeout(() => process.exit(), 1500)
