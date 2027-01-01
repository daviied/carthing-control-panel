// Plays a video in a real browser with the extension, opens a different tab, and checks that the Car Thing still gets the video.
// Use: CHROME=<Chromium or Chrome for Testing> node scripts/test-browser.mjs [path of the app]. Normal Chrome does not accept --load-extension.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'

const app = process.argv[2] || resolve('node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const dir = mkdtempSync(join(tmpdir(), 'cp-browser-')), data = join(dir, 'data'), ok = (t) => console.log('ok  ', t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let out = '', seen = ''
const until = async (fn, what, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v } throw new Error(`Timeout: ${what}\n${JSON.stringify(state).slice(0, 600)}\n${seen}\n${out}`) }
let state = {}

// The page records a clip with sound, and plays it again and again. The recording has 60 pictures each second.
const PAGE = `<!doctype html><title>Test clip - YouTube</title><canvas id="c" width="640" height="360"></canvas><div id="host"></div><script>
const v = document.createElement('video'); v.loop = true; v.width = 640; host.attachShadow({ mode: 'open' }).append(v)
const x = c.getContext('2d'); let n = 0; const draw = setInterval(() => { n++; x.fillStyle = 'hsl(' + n * 7 % 360 + ',80%,50%)'; x.fillRect(0, 0, 640, 360); x.fillStyle = '#fff'; x.fillRect(n * 9 % 600, 100, 60, 60) }, 16)
const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(), d = a.createMediaStreamDestination(); g.gain.value = 0.05; o.connect(g).connect(d); o.start(); a.resume()
const s = c.captureStream(60); s.addTrack(d.stream.getAudioTracks()[0]); const m = new MediaRecorder(s, { mimeType: 'video/webm;codecs=vp8,opus' }), b = []
m.ondataavailable = (e) => b.push(e.data); m.onstop = () => { clearInterval(draw); v.src = URL.createObjectURL(new Blob(b)); v.play() }; m.start(500); setTimeout(() => m.stop(), 6000)
setInterval(() => fetch('/at?' + document.visibilityState + (v.src ? ' plays ' : ' records ') + v.currentTime), 200)</script>`
const site = createServer((req, res) => {
  if (req.url.startsWith('/at')) { seen = decodeURIComponent(req.url.slice(4)); return res.end() }
  res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(req.url === '/other' ? '<title>Mail</title>A different tab' : PAGE)
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${site.address().port}`
mkdirSync(data); writeFileSync(join(data, 'settings.json'), '{"token":"tok","firstRun":false}')
const env = { ...process.env, NODE_OPTIONS: '', HOME: dir, XDG_CONFIG_HOME: join(dir, 'config'), CONTROL_PANEL_CONFIG: join(dir, 'config.json'), CONTROL_PANEL_ADB: 'none', CONTROL_PANEL_EXTENSION: dir }
const child = spawn(app, [...(process.argv[2] ? [] : ['dist-desktop/app']), '--no-sandbox', '--hidden', `--user-data-dir=${data}`], { env })
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d })
const sizeOf = (b) => { for (let i = 2; i < b.length;) { const m = b[i + 1]; if (m >= 0xc0 && m <= 0xc2) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + b.readUInt16BE(i + 2) } }
let chrome, folder
const open = (url) => spawn(process.env.CHROME, ['--no-sandbox', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${join(dir, 'chrome')}`, `--load-extension=${folder}`, '--autoplay-policy=no-user-gesture-required', '--proxy-server=direct://', '--host-resolver-rules=MAP claude.ai 127.0.0.1:1', url], { stdio: 'ignore' })
try {
  const url = (await until(() => /editor: (\S+)/.exec(out), 'app start'))[1], wsUrl = url.replace('http', 'ws').replace('localhost', '127.0.0.1')
  const device = async (change) => (await fetch(url + '/api/device', { headers: { 'x-control-panel': '1' }, ...(change ? { method: 'POST', body: JSON.stringify(change) } : {}) })).json()
  for (const origin of [undefined, 'https://example.com', 'chrome-extension://abc']) assert.equal(await new Promise((r) => { const w = new WebSocket(`${wsUrl}/browser`, { origin }); w.on('open', () => r('open')); w.on('error', () => r('refused')) }), 'refused')
  ok('accepts only its own extension')
  folder = (await device({ browser: 'copy' })).browser.folder
  const ws = new WebSocket(`${wsUrl}/screen?token=tok`), frames = []
  const say = (op, more = {}) => ws.send(JSON.stringify({ type: 'cp-video', payload: { op, ...more } }))
  ws.on('message', (d, binary) => { if (binary) { frames.push(sizeOf(d)); say('ack'); return } const m = JSON.parse(d); if (m.type === 'cp-video') state = m.payload })
  await until(() => ws.readyState === 1, 'screen'); setInterval(() => ws.readyState === 1 && say('keep'), 3000)
  chrome = open(base)
  await until(async () => (await device()).browser.online, 'extension', 30000); ok('the extension connects')
  await until(() => / plays [1-9]/.test(seen), 'the test video', 40000); assert.match(seen, /^visible/)
  const speed = async () => { const n = frames.length; await sleep(3000); return (frames.length - n) / 3 }
  say('start'); await until(() => state.state === 'on' && state.media?.playing && frames.length > 5, 'pictures')
  assert.equal(state.name, 'Test clip - YouTube'); assert.deepEqual(frames.at(-1), [800, 450]); ok('finds the video in the browser')
  const before = await speed(); open(base + '/other'); await until(() => /^hidden/.test(seen), 'a different tab'); await sleep(1000); const behind = await speed()
  console.log(`     ${before.toFixed(1)} pictures each second, ${behind.toFixed(1)} behind a different tab`); assert.ok(behind > 12); ok('continues when a different tab is open')
  say('rate', { rate: 60 }); await until(() => frames.at(-1)[0] === 640, '60'); await sleep(500); const fast = await speed(); console.log(`     limit 60: ${fast.toFixed(1)} pictures each second`); assert.ok(fast > 15)
  say('toggle'); await until(() => state.media.playing === false, 'pause'); await sleep(500); const n = frames.length; await sleep(1000); assert.ok(frames.length - n < 3)
  say('seek', { to: 2 }); await until(() => Math.abs(state.media.position - 2) < 0.2 && frames.length > n, 'seek'); say('toggle'); await until(() => state.media.playing, 'play'); ok('pause, seek, and play go to the tab')
  say('list'); await until(() => state.state === 'list', 'list'); assert.equal(state.windows[0].name, 'Test clip - YouTube'); assert.match(state.windows[0].image, /^data:image\/jpeg/); ok('shows the tab first in the list')
  say('use', { id: state.windows[0].id }); await until(() => state.state === 'on' && state.media, 'use')
  // The address of an open Claude chat goes to the app, but only if there are automatic buttons.
  const call = async (path, method = 'GET', body) => (await fetch(`${url}/api/${path}`, { method, headers: { 'x-control-panel': '1' }, body: body && JSON.stringify(body) })).json()
  open('https://claude.ai/chat/first-chat-1'); await sleep(2000); assert.equal((await call('projects')).list.length, 0)
  const { config } = await call('state'); config.pages[1].kind = 'projects'; await call('config', 'PUT', config)
  const found = await until(async () => (await call('projects')).list[0], 'chat of the tab', 30000); assert.equal(found.id, 'https://claude.ai/chat/first-chat-1'); ok('tells the app which Claude chat is open')
  say('stop'); await until(() => state.state === 'off', 'stop'); await sleep(300); const e = frames.length; await sleep(800); assert.equal(frames.length, e)
  say('start'); await until(() => state.state === 'on', 'start again'); chrome.kill(); await until(() => state.state === 'off' && /closed/.test(state.message), 'browser closed'); ok('stops with the screen and with the browser')
} catch (e) { console.error(e); process.exitCode = 1 }
chrome?.kill(); child.kill(); site.closeAllConnections(); site.close()
setTimeout(() => process.exit(), 1000)
