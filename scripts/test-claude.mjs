// Shows a chat of a simulated Claude site on a simulated Car Thing.
// Use: node scripts/test-claude.mjs [path of the app]
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'

const app = process.argv[2] || resolve('node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const dir = mkdtempSync(join(tmpdir(), 'cp-claude-')), data = join(dir, 'data'), ok = (t) => console.log('ok  ', t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let out = '', signedIn = false, view = {}
const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v } throw new Error(`Timeout: ${what}\n${JSON.stringify(view)}\n${out}`) }

// The chat is in an inner area that scrolls, like on the real site. A new line comes each 400 ms.
const PAGE = `<!doctype html><meta charset="utf-8"><title>Plan the garden - Claude</title><style>body{margin:0;height:100vh;display:flex;flex-direction:column;font:19px/1.5 sans-serif;background:#262624;color:#eee}main{flex:1;overflow-y:auto;padding:16px 24px}footer{padding:14px 24px;border-top:1px solid #555;color:#999}p{margin:0 0 14px}</style><main id="m"><div data-testid="user-message"><p>How do I grow tomatoes?</p></div><div><h2>A short plan</h2><p>Use <b>good</b> soil.<button>Copy</button></p><ul><li>Water</li><li><p>Sun</p></li></ul><pre><code>if (dry) {
  water()
}</code></pre><table><tr><th>Month</th><th>Work</th></tr><tr><td>May</td><td>Plant</td></tr></table></div></main><nav>All chats</nav><footer>Reply to Claude…</footer><button aria-label="Stop response">x</button><script>
let n = 0; const add = () => { const p = document.createElement('p'); p.textContent = ++n + '. Tomatoes need sun and a warm place. Plant them after the last frost, and give them water in the morning.'; m.append(p) }
for (let i = 0; i < 20; i++) add(); setInterval(add, 400)
setInterval(() => fetch('/at?top=' + Math.round(m.scrollTop) + '&left=' + Math.round(m.scrollHeight - m.clientHeight - m.scrollTop) + '&w=' + innerWidth), 100)</script>`
const site = createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/at') { view = Object.fromEntries([...u.searchParams].map(([k, v]) => [k, +v])); return res.end() }
  if (u.pathname !== '/login' && !signedIn) { res.writeHead(302, { Location: '/login' }); return res.end() }
  res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(u.pathname === '/login' ? '<title>Sign in - Claude</title>Sign in' : PAGE)
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${site.address().port}`
mkdirSync(data); writeFileSync(join(data, 'settings.json'), '{"token":"tok","firstRun":false}')
const child = spawn(app, [...(process.argv[2] ? [] : ['dist-desktop/app']), '--no-sandbox', '--hidden', `--user-data-dir=${data}`], { env: { ...process.env, NODE_OPTIONS: '', HOME: dir, XDG_CONFIG_HOME: join(dir, 'config'), CONTROL_PANEL_CONFIG: join(dir, 'config.json'), CONTROL_PANEL_ADB: 'none', CONTROL_PANEL_CLAUDE_URL: base } })
for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d })
try {
  const url = (await until(() => /editor: (\S+)/.exec(out), 'app start'))[1]
  const device = async (claude) => (await fetch(url + '/api/device', { headers: { 'x-control-panel': '1' }, ...(claude ? { method: 'POST', body: JSON.stringify({ claude }) } : {}) })).json()
  const ws = new WebSocket(`${url.replace('http', 'ws')}/screen?token=tok`), frames = []
  let state = {}, text = [], busy = null, parts = 0
  const say = (op, more = {}) => ws.send(JSON.stringify({ type: 'cp-claude', payload: { op, ...more } }))
  ws.on('message', (d, binary) => { if (binary) { frames.push(d); say('ack'); return } const m = JSON.parse(d); if (m.type === 'cp-claude') state = m.payload; if (m.type === 'cp-claude-text') { const t = m.payload; assert.ok(t.from <= text.length); text = [...text.slice(0, t.from), ...t.blocks]; busy = t.busy; if (t.from) parts++ } })
  await until(() => ws.readyState === 1, 'screen')
  say('open', { id: '' }); await until(() => /Add a chat first/.test(state.message), 'empty list')
  for (const bad of ['https://example.com/chat/1', `${base}/login`, base, 'file:///etc/passwd', 'x']) assert.match((await device({ op: 'add', url: bad })).error, /not a link/)
  const { chats } = (await device({ op: 'add', url: `${base}/chat/abc?x=1` })).claude
  assert.equal(chats.length, 1); assert.equal(JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')).claude.chats[0].url, `${base}/chat/abc`); 
  const code = (await device({ op: 'add', url: `${base}/code/session_01` })).claude.chats; assert.equal(code.length, 2); await device({ op: 'remove', id: code[1].id }); ok('adds a chat, and accepts only the Claude site')
  say('open', { id: '' }); await until(() => /Sign in/.test(state.message), 'sign-in message'); ok('tells the user to sign in')
  signedIn = true
  say('open', { id: chats[0].id }); await until(() => state.state === 'on' && text.length > 20, 'text')
  assert.deepEqual(text.slice(0, 9), [['u', 'How do I grow tomatoes?'], ['h', 'A short plan'], ['p', 'Use good soil.'], ['li', 'Water'], ['li', 'Sun'], ['code', 'if (dry) {\n  water()\n}'], ['p', 'Month | Work'], ['p', 'May | Plant'], text[8]])
  assert.match(text[8][1], /^1\. Tomatoes/); assert.ok(!/Copy|Reply|All chats/.test(JSON.stringify(text))); assert.equal(busy, true); assert.equal(frames.length, 0); ok('sends only the text of the chat')
  const k = text.length; await until(() => text.length > k + 2 && parts > 1, 'new text'); ok('sends only new text while Claude writes')
  say('picture', { on: true }); await until(() => state.picture && frames.length > 3, 'pictures')
  await until(() => state.name === 'Plan the garden', 'name'); assert.equal(view.w, 736); assert.equal(frames.at(-1)[0], 0xff); ok('shows the chat, and reads its name')
  await until(() => view.top > 300 && view.left < 200, 'end of the chat'); await sleep(2500); assert.ok(view.left < 200); ok('follows new text')
  say('scroll', { y: -500 }); await until(() => state.follow === false, 'scroll'); await sleep(300); const top = view.top; await sleep(1500); assert.equal(view.top, top); assert.ok(view.left > 400); ok('scrolls, and does not jump while the user reads')
  if (process.env.SAVE) writeFileSync(process.env.SAVE, frames.at(-1))
  say('end'); await until(() => view.left < 200 && state.follow, 'end'); ok('goes back to the newest text')
  assert.equal((await device({ op: 'rename', id: chats[0].id, name: 'Garden' })).claude.chats[0].name, 'Garden')
  say('stop'); await until(() => state.state === 'off', 'stop'); const n = frames.length; await sleep(800); assert.equal(frames.length, n)
  assert.equal((await device({ op: 'remove', id: chats[0].id })).claude.chats.length, 0); ok('stops, renames, and removes')
  ws.close()
} catch (e) { console.error(e); process.exitCode = 1 }
child.kill(); site.closeAllConnections(); site.close()
setTimeout(() => process.exit(), 1000)
