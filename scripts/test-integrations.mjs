// Tests the cameras, the prices, and the GitHub builds with fake servers. It needs no console and no Internet.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeGitHub, fakeUnifi, fakeYahoo } from './fake-services.mjs'

const dir = mkdtempSync(join(tmpdir(), 'cp-int-'))
const yahoo = await fakeYahoo(), github = await fakeGitHub()
Object.assign(process.env, { CONTROL_PANEL_CONFIG: join(dir, 'config.json'), CONTROL_PANEL_YAHOO_URL: yahoo.url, CONTROL_PANEL_GITHUB_URL: github.url, CLAUDE_CONFIG_DIR: join(dir, 'claude') })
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

  // ---- UniFi Network on the same console
  {
    const net = unifi.got.net, { data: st } = await api('GET', 'state'), before = structuredClone(st.config), c = st.config
    const { data: l } = await api('GET', 'unifi'); assert.equal(l.message, '')
    assert.deepEqual(l.items.map((i) => [i.id, i.name, i.value]), [['wifi/w2', 'Guest', 'Off'], ['wifi/w1', 'Home', 'On'], ['client/aa:00:00:00:00:04', 'Console', 'Blocked'], ['client/aa:00:00:00:00:01', 'phone', 'Online'], ['client/aa:00:00:00:00:02', 'TV', 'Online'],
      ['device/78:00:00:00:00:02', 'Hall AP', 'Online'], ['device/78:00:00:00:00:01', 'Switch', 'Online'], ['port/78:00:00:00:00:01/2', 'Switch: Port 2', 'On'], ['port/78:00:00:00:00:01/1', 'Switch: Uplink', 'On'], ['rule/policy/p1', 'Block kids (Firewall policy)', 'Off'], ['rule/qos/q2', 'Calls first (QoS policy)', 'On'], ['rule/qos/1f05a4d5-cfd9-4870-85ae-e3f02ea8540c', 'Limit kids (QoS policy)', 'Off'], ['rule/traffic/t1', 'No games (Traffic rule)', 'On'], ['rule/forward/f1', 'Web (Port forward)', 'On']])
    assert.ok(!JSON.stringify(l).includes('wifi-secret')); ok('finds the WiFi networks, clients, devices, ports, and rules')
    net.reads.length = 0; await new Promise((r) => setTimeout(r, 1500)); assert.deepEqual(net.reads, [])
    const ids = l.items.map((i) => i.id), show = [...ids, 'internet', 'latency', 'down', 'up', 'clients']
    c.pages[0].tiles = await Promise.all(show.slice(0, 12).map(async (item, slot) => ({ id: 'u' + slot, slot, label: item, icon: 'wifi', color: '#ffffff', ...(await api('POST', 'preset', { type: 'unifi', item, op: 'toggle' })).data })))
    c.pages[1].tiles = await Promise.all(show.slice(12).map(async (item, slot) => ({ id: 'v' + slot, slot, label: '$(unifi:wifi_clients/w1)', icon: 'wifi', color: '#ffffff', ...(await api('POST', 'preset', { type: 'unifi', item })).data })))
    assert.deepEqual((await api('PUT', 'config', c)).status, 200)
    const now = () => core.panel.state.unifi, press = (id, hold) => { const i = ids.indexOf(id); return core.panel.pressTile(i < 12 ? 'u' + i : 'v' + (i - 12), hold) }
    await until(() => now().internet && now()['wifi_clients/w1'], 'values'); assert.deepEqual([now().internet, now().latency, now().down, now().up, now().clients, now()['wifi_clients/w1'], now()['rule/policy/p1']], ['Online', '12', '20.0 Mb/s', '100 kb/s', '2', '1', 'Off']); ok('shows the Internet status, the speed, and the clients')
    assert.equal(await press('wifi/w2'), 'Guest is on'); assert.equal(now()['wifi/w2'], 'On'); assert.deepEqual(net.writes.at(-1), ['PUT', '/api/s/default/rest/wlanconf/w2', { enabled: true }])
    assert.equal(await press('client/aa:00:00:00:00:01'), 'phone is blocked'); assert.equal(now()['client/aa:00:00:00:00:01'], 'Blocked'); assert.deepEqual(net.writes.at(-1)[2], { cmd: 'block-sta', mac: 'aa:00:00:00:00:01' })
    await press('client/aa:00:00:00:00:04'); assert.equal(net.writes.at(-1)[2].cmd, 'unblock-sta'); assert.equal(now()['client/aa:00:00:00:00:04'], 'Offline'); ok('turns WiFi on and off, and blocks clients')
    await press('rule/policy/p1'); assert.deepEqual(net.writes.at(-1), ['PUT', '/v2/api/site/default/firewall-policies/p1', { _id: 'p1', name: 'Block kids', enabled: true, action: 'BLOCK', source: { zone_id: 'z' } }]); assert.equal(now()['rule/policy/p1'], 'On')
    await press('rule/traffic/t1'); await press('rule/forward/f1'); assert.equal(net.traffic[0].enabled, false); assert.equal(net.forward[0].enabled, false); ok('turns rules on and off, and keeps their other settings')
    const two = 'port/78:00:00:00:00:01/2'; await press(two); assert.deepEqual(net.writes.at(-1), ['PUT', '/api/s/default/rest/device/d1', { port_overrides: [{ port_idx: 1, name: 'Uplink', portconf_id: 'pc1', poe_mode: 'auto' }, { port_idx: 2, poe_mode: 'off', portconf_id: 'pc9' }] }]); assert.equal(now()[two], 'Off')
    await assert.rejects(press(two, true), /no power/); await press(two); assert.equal(net.device[0].port_table[1].poe_mode, 'auto'); await press(two, true); assert.deepEqual(net.writes.at(-1)[2], { cmd: 'power-cycle', mac: '78:00:00:00:00:01', port_idx: 2 })
    await press('device/78:00:00:00:00:02'); assert.deepEqual(net.writes.at(-1)[2], { cmd: 'restart', mac: '78:00:00:00:00:02', reboot_type: 'soft' }); assert.equal(now()['device/78:00:00:00:00:02'], 'Restarting'); ok('controls the power of a port, and restarts a device')
    {
      c.pages[2] = { ...c.pages[2], kind: 'qos', tiles: [] }; const q = '1f05a4d5-cfd9-4870-85ae-e3f02ea8540c'
      c.pages[1].tiles[0].steps = [5.5, 20].map((down) => [{ type: 'unifi', item: 'rule/qos/' + q, op: 'limit', down, up: 0 }]); c.pages[1].tiles[1].steps = [[{ type: 'unifi', item: 'rule/qos/' + q, op: 'limit', down: 0, up: 3 }]]
      await api('PUT', 'config', c); await until(() => core.panel.state.qos.length === 2 && now()['qos_limit/' + q], 'QoS page'); assert.equal(now()['qos_limit/' + q], '↓ 5 Mb/s'); assert.deepEqual(core.panel.state.qos, [{ id: q, name: 'Limit kids', limit: true }, { id: 'q2', name: 'Calls first', limit: false }])
      const raw = structuredClone(net.qos[0]); assert.equal(await core.panel.pressTile('qos:' + q), 'Limit kids is on'); assert.deepEqual(net.writes.at(-1), ['PUT', '/v2/api/site/default/qos-rules/' + q, { ...raw, enabled: true }]); assert.equal(now()['rule/qos/' + q], 'On')
      assert.equal(await core.panel.pressTile('v0'), 'Limit kids: ↓ 5.5 Mb/s'); await core.panel.pressTile('v0'); assert.deepEqual(net.writes.at(-1)[2], { ...raw, enabled: true, download_limit_kbps: 20000 }); assert.equal(now()['qos_limit/' + q], '↓ 20 Mb/s')
      const n = net.writes.length; await assert.rejects(core.panel.pressTile('v1'), /no upload limit/); assert.equal(net.writes.length, n); ok('turns QoS policies on and off, and changes their limits')
    }
    // This computer
    const os = createRequire(import.meta.url)('node:os'), real = os.networkInterfaces; os.networkInterfaces = () => ({ e: [{ mac: 'AA:00:00:00:00:02' }] })
    const n = net.writes.length; await assert.rejects(press('client/aa:00:00:00:00:02'), /computer that you use/); await assert.rejects(press(two), /uses this port/); await assert.rejects(press(two, true), /uses this port/)
    os.networkInterfaces = () => ({ w: [{ mac: 'aa:00:00:00:00:01' }] }); await assert.rejects(press('wifi/w1'), /uses Home/); os.networkInterfaces = real; assert.equal(net.writes.length, n); ok('does not lock out its own computer')
    unifi.expire(); await press('wifi/w2'); assert.equal(net.wlan[1].enabled, false); assert.equal(unifi.got.noToken, 0)
    net.old = true; core.panel.network.cache.clear(); assert.equal((await api('GET', 'unifi')).data.items.filter((i) => i.kind === 'rule').length, 4)
    net.denied = true; core.panel.network.cache.clear(); await assert.rejects(press('wifi/w1'), /permission/); assert.match((await api('GET', 'unifi')).data.message, /permission/); net.denied = net.old = false; ok('works with an older console, and tells if the user has no permission')
    core.panel.network.cache.clear(); unifi.got.noProtect = true; const r = await protect({ op: 'connect', host, user: 'panel', password: 'secret-pw' }); assert.equal(r.state, 'ready', r.message); assert.equal((await api('GET', 'unifi')).data.items.length, 14)
    unifi.got.noProtect = false; assert.equal((await protect({ op: 'connect', host, user: 'panel', password: 'secret-pw' })).cameras.length, 3); ok('works without access to the cameras')
    await api('PUT', 'config', before)
  }
  const rest = () => new Promise((r) => setTimeout(r, 300)) // old connections close

  // A new start uses the saved connection. A different certificate stops it before the password goes out.
  core.stop(); core = new Core({ send }); await core.start(); core.receive('cp-hello', { full: true })
  await rest(); await until(async () => (await api('GET', 'protect')).data.state === 'ready', 'saved connection'); ok('connects again after a restart')
  core.stop(); unifi.setCert(createIdentity()); unifi.drop()
  const logins = unifi.got.logins
  core = new Core({ send }); await core.start(); core.receive('cp-hello', { full: true })
  await rest(); await until(async () => /certificate/.test((await api('GET', 'protect')).data.message), 'certificate'); assert.equal(unifi.got.logins, logins); ok('does not sign in at a console with a different certificate')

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
  const repo = async (name, slot) => ({ id: 'g' + slot, slot, label: '$(build_title:' + name + ')', icon: 'git-branch', color: '#e8eaed', ...(await api('POST', 'preset', { type: 'build', repo: name, view: 'page' })).data })
  config.pages[1].tiles = await Promise.all(['me/app@dev/x', 'me/secret'].map(repo)); const first = (await api('PUT', 'config', config)).data.pages[1].tiles[0]
  assert.deepEqual([first.steps[0][0], first.hold[0]], [{ type: 'build', repo: 'me/app@dev/x', view: 'page' }, { type: 'build', repo: 'me/app@dev/x', view: 'builds' }])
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

  // ---- progress of a build, and automatic projects
  {
    const pause = () => new Promise((r) => setTimeout(r, 300)) // old connections close
    core.stop(); github.got.limit = false
    const ago = (s) => new Date(Date.now() - s * 1000).toISOString(), session = 'https://claude.ai/code/session_abc123'
    const run = (id, status, conclusion, sha, from, to) => ({ id, workflow_id: 1, status, conclusion, head_sha: sha, head_branch: 'main', display_title: 'Paint the door', run_attempt: 1, run_started_at: ago(from), updated_at: ago(to), html_url: `https://github.com/me/app/actions/runs/${id}`, head_commit: { message: `Paint\n\nClaude-Session: ${session}` } })
    github.got.runs = [run(9, 'in_progress', null, 'z', 60, 5), run(8, 'completed', 'success', 'y', 900, 700)]
    github.got.jobs = [{ name: 'test', status: 'completed', conclusion: 'success', started_at: ago(60), completed_at: ago(30), steps: [{ name: 'a', status: 'completed', conclusion: 'success' }] },
      { name: 'build', status: 'in_progress', started_at: ago(28), completed_at: null, steps: [{ name: 'Set up', status: 'completed', conclusion: 'success' }, { name: 'Compile', status: 'in_progress' }, { name: 'Pack', status: 'queued' }] }]
    core = new Core({ send }); await core.start(); core.panel.backend.open = async (u) => { opened = u }; await pause()
    let opened = ''
    await api('POST', 'github', { op: 'connect', token: github.TOKEN })
    sent = []; core.receive('cp-build', { op: 'open', repo: 'me/app' })
    const v = await until(() => of('cp-build')[0], 'progress'); assert.equal(v.status, 'Running'); assert.equal(v.usual, 200); assert.ok(Math.abs(v.seconds - 60) < 3); assert.equal(v.branch, 'main')
    assert.deepEqual(v.jobs.map((j) => [j.name, j.status, j.step, j.done, j.total]), [['test', 'Passed', '', 1, 1], ['build', 'Running', 'Compile', 1, 3]]); ok('shows jobs, steps, and the usual time of a build')
    core.receive('cp-build', { op: 'page' }); await until(() => opened, 'page'); assert.equal(opened, 'https://github.com/me/app/actions/runs/9')
    github.got.jobs[1].steps[1].status = 'completed'; github.got.jobs[1].steps[2].status = 'in_progress'; await until(() => of('cp-build').at(-1).jobs[1].step === 'Pack', 'next step'); core.receive('cp-build', { op: 'stop' }); const n = of('cp-build').length; await new Promise((r) => setTimeout(r, 4500)); assert.equal(of('cp-build').length, n); ok('follows the build, and stops with the view')

    const projects = async (c) => (await api(c ? 'POST' : 'GET', 'projects', c)).data
    github.got.repos = [{ full_name: 'me/app', pushed_at: ago(600) }, { full_name: 'me/old', pushed_at: ago(90000) }]
    const code = join(dir, 'code', 'plain', 'src'); mkdirSync(code, { recursive: true }); mkdirSync(join(dir, 'code', 'plain', '.git')); writeFileSync(join(dir, 'code', 'plain', '.git', 'config'), '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:me/plain.git\n\tfetch = x\n')
    mkdirSync(join(dir, 'claude', 'projects', 'x'), { recursive: true }); writeFileSync(join(dir, 'claude', 'projects', 'x', 's.jsonl'), JSON.stringify({ type: 'user', cwd: code }) + '\n')
    core.receive('cp-hello', {}); await new Promise((r) => setTimeout(r, 3500)); assert.deepEqual((await projects()).list, [], 'nothing without automatic buttons'); assert.equal((await projects()).on, false)
    config.pages[2] = { ...config.pages[2], kind: 'projects' }; await api('PUT', 'config', config)
    await until(async () => { const l = (await projects()).list; return l.length === 2 && l.every((p) => p.chat) }, 'projects')
    const { list } = await projects(); assert.deepEqual(list.map((p) => p.repo), ['me/plain', 'me/app']); assert.equal(core.panel.projects.chat(1).url, session); assert.equal(core.panel.projects.chat(0).url, 'https://claude.ai/code/session_fromcommit'); ok('finds new pushes and local Claude Code folders, and connects their chats')
    sent = []; await core.panel.pressTile('auto2:build', false, 'me'); assert.deepEqual(of('cp-do')[0].action, { type: 'build', repo: 'auto2', view: 'progress' }); await core.panel.pressTile('auto2:build', true); assert.equal(opened, 'https://github.com/me/app')
    await core.panel.pressTile('auto1:chat'); assert.deepEqual(of('cp-do')[1].action, { type: 'claude', chat: 'auto1' }); await assert.rejects(core.panel.pressTile('auto5:build')); ok('the automatic buttons work')
    const p = core.panel.projects
    p.visit('https://github.com/torvalds/linux', 'x'); p.visit('https://example.com/a/b', 'x'); p.visit('https://claude.ai/settings/profile', 'x'); assert.equal((await projects()).list.length, 2)
    p.visit('https://claude.ai/chat/1234-abcd', 'Plan the garden - Claude'); assert.deepEqual((await projects()).list[0], { ...(await projects()).list[0], name: 'Plan the garden', repo: '' }); p.visit(session, 'Door work - Claude'); assert.equal((await projects()).list[0].chat, 'Door work'); ok('a chat in the browser tab becomes a project')
    await projects({ op: 'remove', id: 'me/plain' }); await new Promise((r) => setTimeout(r, 3500)); assert.ok(!(await projects()).list.some((x) => x.repo === 'me/plain')); ok('a removed project stays away until new work')
    await projects({ op: 'keep', id: 'me/app', on: true }); core.stop()
    const file = join(dir, 'projects.json'), d = JSON.parse(readFileSync(file)); d.list.forEach((x) => { x.used -= 90000e3; delete x.seen }); writeFileSync(file, JSON.stringify(d)); github.got.repos = []
    writeFileSync(join(dir, 'claude', 'projects', 'x', 's.jsonl'), ''); core = new Core({ send }); await core.start(); await pause(); core.receive('cp-hello', {})
    await until(async () => (await projects()).list.length === 1, 'end of a day'); assert.equal((await projects()).list[0].repo, 'me/app'); ok('forgets a project after one day, but keeps a marked one')
  }
  assert.equal((await protect({ op: 'remove' })).state, 'off'); assert.throws(() => readFileSync(file)); ok('removes the connection')
} catch (e) { console.error(e); process.exitCode = 1 }
core.stop(); unifi.server.closeAllConnections(); unifi.server.close(); yahoo.server.closeAllConnections(); yahoo.server.close(); github.server.closeAllConnections(); github.server.close()
setTimeout(() => process.exit(), 300)
