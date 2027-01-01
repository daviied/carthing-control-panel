import { app, BrowserWindow, Menu, nativeImage, Notification, powerMonitor, shell, Tray } from 'electron'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DeviceStatus } from '../shared/types'
import { Core } from '../server/core'
import { Browser } from './browser'
import { Claude, claudeDefaults } from './claude'
import { CarThing } from './device'
import { createIdentity, Identity } from './identity'
import { Remote, remoteDefaults } from './remote'
import { Screen } from './screen'
import { Video } from './video'
import { updateDefaults, Updater } from './update'

// ---- settings
const settingsFile = join(app.getPath('userData'), 'settings.json')
const settings = { token: randomBytes(24).toString('hex'), brightness: 80, firstRun: true, identity: null as Identity | null, remote: remoteDefaults(), update: updateDefaults(), claude: claudeDefaults(), video: { rate: 30 }, version: '', reopen: false }
try { Object.assign(settings, JSON.parse(readFileSync(settingsFile, 'utf8'))) } catch { /* first start */ }
const saveSettings = (): void => {
  mkdirSync(dirname(settingsFile), { recursive: true })
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 })
}

// ---- start at login
const autostartFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'carthing-control-panel.desktop')
const windows = process.platform === 'win32'
const hasAutostart = (): boolean => (windows ? app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin : existsSync(autostartFile))
function setAutostart(on: boolean): void {
  if (windows) return app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] })
  if (!on) return rmSync(autostartFile, { force: true })
  mkdirSync(dirname(autostartFile), { recursive: true })
  writeFileSync(autostartFile, `[Desktop Entry]\nType=Application\nName=Car Thing Control Panel\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nIcon=carthing-control-panel\nX-GNOME-Autostart-enabled=true\n`)
}

// ---- adb
function findAdb(): string {
  if (process.env.CONTROL_PANEL_ADB) return process.env.CONTROL_PANEL_ADB
  const from = join(process.resourcesPath, 'adb')
  if (!windows || !existsSync(from)) return 'adb'
  // adb stays open in the background. A copy lets the installer replace the app.
  const to = join(app.getPath('userData'), 'adb')
  mkdirSync(to, { recursive: true })
  for (const f of readdirSync(from)) {
    try {
      if (existsSync(join(to, f)) && statSync(join(to, f)).size === statSync(join(from, f)).size) continue
      copyFileSync(join(from, f), join(to, f))
    } catch { /* the old copy is in use, and it works */ }
  }
  return join(to, 'adb.exe')
}

// ---- album art, small enough for the Car Thing
async function loadArt(url: string): Promise<string | null> {
  let data: Buffer
  if (url.startsWith('file:')) data = await readFile(fileURLToPath(url))
  else if (url.startsWith('data:')) data = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
  else if (/^https?:/.test(url)) {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!r.ok) return null
    data = Buffer.from(await r.arrayBuffer())
  } else return null
  const img = nativeImage.createFromBuffer(data)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  return 'data:image/jpeg;base64,' + img.resize(width > height ? { height: 300 } : { width: 300 }).toJPEG(85).toString('base64')
}

let win: BrowserWindow | null = null
let tray: Tray | null = null
let core: Core
let car: CarThing
let screen: Screen
let remote: Remote
let updater: Updater
let video: Video
let browser: Browser
let claude: Claude
let lastTouch = 0 // last use of the Car Thing
let afterQuit: (() => void) | null = null
let quitting = false
const icon = join(__dirname, 'icon.png')

function openWindow(): void {
  if (win) { win.show(); win.focus(); return }
  win = new BrowserWindow({
    width: 1240, height: 900, minWidth: 380, minHeight: 500, backgroundColor: '#0c0e11', autoHideMenuBar: true, icon, title: 'Car Thing Control Panel',
    webPreferences: { spellcheck: false, contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  const url = core.editor!.url
  win.webContents.setWindowOpenHandler((d) => { if (/^https?:/.test(d.url)) void shell.openExternal(d.url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e) => { if (!e.url.startsWith(url + '/')) e.preventDefault() })
  win.on('closed', () => { win = null })
  void win.loadURL(url)
}

let drawn = ''
function drawTray(): void {
  if (!tray || !car) return
  const r = remote.status(), u = updater.status()
  // A new menu closes an open one, so make it only after a change.
  const key = JSON.stringify([car.status, hasAutostart(), r.active, r.online, r.hosts, u.state, u.version])
  if (key === drawn) return
  drawn = key
  tray.setToolTip(`Control Panel: ${car.status.message}`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: car.status.message, enabled: false },
    { type: 'separator' },
    { label: 'Open editor', click: openWindow },
    { label: 'Restart the Car Thing screen', enabled: car.status.state === 'ready', click: () => void car.restartScreen().catch(() => {}) },
    ...(r.hosts.length ? [{ label: 'The Car Thing shows', submenu: [{ id: '', name: 'This computer' }, ...r.hosts].map((h) => (
      { label: h.name, type: 'radio' as const, checked: (r.active || '') === h.id, click: () => void remote.command({ op: 'use', id: h.id }) })) }] : []),
    { label: 'Start at login', type: 'checkbox', checked: hasAutostart(), click: (i) => { setAutostart(i.checked); drawTray() } },
    ...(u.state === 'off' ? [] : [u.state === 'ready' || u.state === 'available'
      ? { label: `Install version ${u.version}`, click: () => void updater.install() }
      : { label: 'Check for updates', enabled: !['checking', 'downloading', 'installing'].includes(u.state), click: () => { openWindow(); void updater.check(true) } }]),
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]))
}

const status = (): DeviceStatus => ({ ...car.status, brightness: settings.brightness, autostart: hasAutostart(), version: app.getVersion(), remote: remote.status(), update: updater.status(), claude: claude.status(), browser: browser.status() })

function notify(body: string, click: () => void): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title: 'Car Thing Control Panel', body })
  n.on('click', click)
  n.show()
}

async function main(): Promise<void> {
  Menu.setApplicationMenu(null)
  settings.identity ||= createIdentity()
  settings.remote = { ...remoteDefaults(), ...settings.remote }
  settings.update = { ...updateDefaults(), ...settings.update }
  updater = new Updater({
    version: app.getVersion(), enabled: app.isPackaged && (windows || process.platform === 'linux'), dir: join(app.getPath('userData'), 'updates'),
    settings: settings.update, save: saveSettings, onChange: drawTray,
    onReady: (version) => { if (!windows) notify(`Version ${version} is ready. Click to install it.`, () => void updater.install()) },
    isIdle: () => !win && powerMonitor.getSystemIdleTime() > 300 && Date.now() - lastTouch > 300e3,
    quit: (then) => {
      settings.reopen = !!win
      saveSettings()
      if (then === 'relaunch') app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--hidden' && a !== '--updated'), '--updated'] })
      else afterQuit = then
      app.quit()
    }
  })
  const touch = (type: string): void => { if (type !== 'cp-hello' && type !== 'cp-cam-get') lastTouch = Date.now() }
  screen = new Screen(settings.token, (type, payload) => (touch(type), remote.away ? remote.send(type, payload) : core.receive(type, payload)),
    () => screen.send('cp-link', remote.waiting))
  remote = new Remote({
    name: hostname().replace(/\.local$/, ''), identity: settings.identity, settings: settings.remote, save: saveSettings, onChange: drawTray,
    receive: (type, payload) => { touch(type); core.receive(type, payload) },
    toScreen: (type, payload) => (type === 'cp-video-frame' ? screen.frame(Buffer.from(String(payload), 'base64')) : screen.send(type, payload)),
    resetScreen: () => screen.reset(),
    onPending: (name) => {
      if (!Notification.isSupported()) return openWindow()
      notify(`${name} wants to control this computer. Click to answer.`, openWindow)
    }
  })
  const sendFrame = (jpeg: Buffer): void => { if (!remote.away) screen.frame(jpeg); if (remote.status().guests.some((g) => g.online)) remote.broadcast('cp-video-frame', jpeg.toString('base64')) }
  browser = new Browser({
    from: join(__dirname, 'extension'), to: join(process.env.CONTROL_PANEL_EXTENSION || app.getPath('documents'), 'Car Thing browser extension'), version: app.getVersion(),
    onFrame: sendFrame, onMessage: (m) => video.fromTab(m), watch: () => core.panel.projects.on, onVisit: (url, title) => core.panel.projects.visit(url, title), onChange: drawTray
  })
  video = new Video({
    browser, settings: settings.video, save: saveSettings,
    page: join(__dirname, 'capture.html'), preload: join(__dirname, 'capture.cjs'),
    send: (s) => { if (!remote.away) screen.send('cp-video', s); remote.broadcast('cp-video', s) },
    frame: sendFrame,
    song: () => core.panel.song,
    own: () => BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId())
  })
  claude = new Claude({
    settings: settings.claude, save: () => { saveSettings(); core.panel.projects.save() }, icon,
    auto: () => [1, 2, 3, 4, 5, 6].map((n) => { const c = core.panel.projects.chat(n - 1); return c && Object.defineProperty(c, 'id', { value: `auto${n}`, enumerable: false, configurable: true }) as typeof c & { id: string } }),
    report: (text) => { const file = join(process.env.CONTROL_PANEL_EXTENSION || app.getPath('documents'), 'Car Thing Claude page report.txt'); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); if (!process.env.CONTROL_PANEL_EXTENSION) shell.showItemInFolder(file) },
    visit: (url, title) => core.panel.projects.visit(url, title), notify: (text) => notify(text, () => {}),
    text: (t) => { if (!remote.away) screen.send('cp-claude-text', t); remote.broadcast('cp-claude-text', t) },
    send: (s) => { if (!remote.away) screen.send('cp-claude', s); remote.broadcast('cp-claude', s) },
    frame: sendFrame
  })
  core = new Core({
    claude: (m) => claude.receive(m),
    video: (m) => video.receive(m),
    send: (type, payload) => { if (!remote.away) screen.send(type, payload); remote.broadcast(type, payload) },
    openEditor: openWindow,
    loadArt,
    desktop: {
      status,
      async set(change) {
        if (typeof change?.brightness === 'number') {
          settings.brightness = Math.max(1, Math.min(100, Math.round(change.brightness)))
          saveSettings()
          await car.updateBrightness()
        }
        if (typeof change?.autostart === 'boolean') { setAutostart(change.autostart); drawTray() }
        if (change?.remote) await remote.command(change.remote)
        if (change?.update) await updater.command(change.update)
        if (change?.claude) await claude.command(change.claude)
        if (change?.browser) { const folder = browser.copy(); if (change.browser === 'open') void shell.openPath(folder) }
        if (change?.restart) await car.restartScreen()
        return status()
      }
    }
  })
  await core.start()
  const { server, url } = core.editor!
  if (windows) app.setAppUserModelId('com.carthing.controlpanel')
  screen.attach(server)
  browser.attach(server)
  car = new CarThing(findAdb(), readFileSync(join(__dirname, 'screen.html'), 'utf8'), +new URL(url).port, settings.token, () => settings.brightness, drawTray)
  if (settings.firstRun) { setAutostart(true); settings.firstRun = false }
  const updated = settings.version && settings.version !== app.getVersion(), reopen = settings.reopen
  settings.version = app.getVersion()
  settings.reopen = false
  saveSettings()
  try {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32 }))
    tray.on('click', openWindow)
    drawTray()
  } catch (e) { console.warn('No tray on this desktop:', (e as Error).message) }
  remote.start()
  car.start()
  updater.start()
  if (updated) notify(`Version ${app.getVersion()} is installed.`, openWindow)
  // An update starts the app with --updated.
  if (process.argv.includes('--updated') ? reopen : !process.argv.includes('--hidden')) openWindow()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (core?.editor) openWindow() })
  app.on('window-all-closed', () => { /* the tray keeps the app open */ })
  app.on('before-quit', (e) => {
    if (quitting) return
    quitting = true
    if (!car) return
    e.preventDefault()
    // Give the Car Thing back, but do not wait long.
    void Promise.race([car.stop(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {}).then(() => { updater.stop(); remote.stop(); video.dispose(); browser.dispose(); claude.dispose(); screen.close(); core.stop(); afterQuit?.(); app.quit() })
  })
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => app.quit())
  app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1) })
}
