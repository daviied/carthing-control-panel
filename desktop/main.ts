import { app, BrowserWindow, Menu, nativeImage, Notification, shell, Tray } from 'electron'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DeviceStatus } from '../shared/types'
import { Core } from '../server/core'
import { CarThing } from './device'
import { createIdentity, Identity } from './identity'
import { Remote, remoteDefaults } from './remote'
import { Screen } from './screen'

// ---- settings
const settingsFile = join(app.getPath('userData'), 'settings.json')
const settings = { token: randomBytes(24).toString('hex'), brightness: 80, firstRun: true, identity: null as Identity | null, remote: remoteDefaults() }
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
  const r = remote.status()
  // A new menu closes an open one, so make it only after a change.
  const key = JSON.stringify([car.status, hasAutostart(), r.active, r.online, r.hosts])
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
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]))
}

const status = (): DeviceStatus => ({ ...car.status, brightness: settings.brightness, autostart: hasAutostart(), version: app.getVersion(), remote: remote.status() })

async function main(): Promise<void> {
  Menu.setApplicationMenu(null)
  settings.identity ||= createIdentity()
  settings.remote = { ...remoteDefaults(), ...settings.remote }
  screen = new Screen(settings.token, (type, payload) => (remote.away ? remote.send(type, payload) : core.receive(type, payload)),
    () => screen.send('cp-link', remote.waiting))
  remote = new Remote({
    name: hostname().replace(/\.local$/, ''), identity: settings.identity, settings: settings.remote, save: saveSettings, onChange: drawTray,
    receive: (type, payload) => core.receive(type, payload),
    toScreen: (type, payload) => screen.send(type, payload),
    resetScreen: () => screen.reset(),
    onPending: (name) => {
      if (!Notification.isSupported()) return openWindow()
      const n = new Notification({ title: 'Car Thing Control Panel', body: `${name} wants to control this computer. Click to answer.` })
      n.on('click', openWindow)
      n.show()
    }
  })
  core = new Core({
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
        if (change?.restart) await car.restartScreen()
        return status()
      }
    }
  })
  await core.start()
  const { server, url } = core.editor!
  if (windows) app.setAppUserModelId('com.carthing.controlpanel')
  screen.attach(server)
  car = new CarThing(findAdb(), readFileSync(join(__dirname, 'screen.html'), 'utf8'), +new URL(url).port, settings.token, () => settings.brightness, drawTray)
  if (settings.firstRun) { setAutostart(true); settings.firstRun = false }
  saveSettings()
  try {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32 }))
    tray.on('click', openWindow)
    drawTray()
  } catch (e) { console.warn('No tray on this desktop:', (e as Error).message) }
  remote.start()
  car.start()
  if (!process.argv.includes('--hidden')) openWindow()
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
    void Promise.race([car.stop(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {}).then(() => { remote.stop(); screen.close(); core.stop(); app.quit() })
  })
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => app.quit())
  app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1) })
}
