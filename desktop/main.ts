import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DeviceStatus } from '../shared/types'
import { Core } from '../server/core'
import { CarThing } from './device'
import { Screen } from './screen'

// ---- settings
const settingsFile = join(app.getPath('userData'), 'settings.json')
const settings = { token: randomBytes(24).toString('hex'), brightness: 80, firstRun: true }
try { Object.assign(settings, JSON.parse(readFileSync(settingsFile, 'utf8'))) } catch { /* first start */ }
const saveSettings = (): void => {
  mkdirSync(dirname(settingsFile), { recursive: true })
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2), { mode: 0o600 })
}

// ---- start at login
const autostartFile = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'autostart', 'carthing-control-panel.desktop')
const hasAutostart = (): boolean => existsSync(autostartFile)
function setAutostart(on: boolean): void {
  if (!on) return rmSync(autostartFile, { force: true })
  mkdirSync(dirname(autostartFile), { recursive: true })
  writeFileSync(autostartFile, `[Desktop Entry]\nType=Application\nName=Car Thing Control Panel\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nIcon=carthing-control-panel\nX-GNOME-Autostart-enabled=true\n`)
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

function drawTray(): void {
  if (!tray) return
  tray.setToolTip(`Control Panel: ${car.status.message}`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: car.status.message, enabled: false },
    { type: 'separator' },
    { label: 'Open editor', click: openWindow },
    { label: 'Restart the Car Thing screen', enabled: car.status.state === 'ready', click: () => void car.restartScreen().catch(() => {}) },
    { label: 'Start at login', type: 'checkbox', checked: hasAutostart(), click: (i) => { setAutostart(i.checked); drawTray() } },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]))
}

const status = (): DeviceStatus => ({ ...car.status, brightness: settings.brightness, autostart: hasAutostart(), version: app.getVersion() })

async function main(): Promise<void> {
  Menu.setApplicationMenu(null)
  screen = new Screen(settings.token, (type, payload) => core.receive(type, payload))
  core = new Core({
    send: (type, payload) => screen.send(type, payload),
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
        if (change?.restart) await car.restartScreen()
        return status()
      }
    }
  })
  await core.start()
  const { server, url } = core.editor!
  screen.attach(server)
  car = new CarThing(readFileSync(join(__dirname, 'screen.html'), 'utf8'), +new URL(url).port, settings.token, () => settings.brightness, drawTray)
  if (settings.firstRun) { setAutostart(true); settings.firstRun = false }
  saveSettings()
  try {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 32 }))
    tray.on('click', openWindow)
    drawTray()
  } catch (e) { console.warn('No tray on this desktop:', (e as Error).message) }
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
    void Promise.race([car.stop(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {}).then(() => { screen.close(); core.stop(); app.quit() })
  })
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => app.quit())
  app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1) })
}
