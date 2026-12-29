import { Server } from 'node:http'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createDeskThing } from '@deskthing/server'
import { DESKTHING_EVENTS } from '@deskthing/types'
import { createBackend } from './platform'
import { startEditor } from './editor'
import { Panel } from './panel'
import { Store } from './store'

const DeskThing = createDeskThing()
let panel: Panel | null = null
let store: Store | null = null
let editor: { server: Server; url: string } | null = null
let idle: NodeJS.Timeout | undefined

const send = (type: string, payload: unknown): void => DeskThing.send({ type, payload } as any)
const toast = (text: string, error = false): void => send('cp-toast', { text, error })

/** Runs a task for the Car Thing and shows its message or error there. */
const attempt = async (fn: () => Promise<string | void> | string | void): Promise<void> => {
  try {
    const message = await fn()
    if (message) toast(message)
  } catch (e) {
    console.warn('Control Panel:', (e as Error).message)
    toast((e as Error).message, true)
  }
}

/** Sensors run only while a panel is on a screen. The client sends "cp-hello" each 10 seconds. */
const awake = (): void => {
  panel?.start()
  clearTimeout(idle)
  idle = setTimeout(() => panel?.stop(), 25000)
}

async function start(): Promise<void> {
  if (panel) return
  store = new Store()
  let queued = false
  panel = new Panel(createBackend(), () => store!.config, () => {
    if (queued) return
    queued = true
    setTimeout(() => { queued = false; if (panel) send('cp-state', panel.state) }, 40)
  })
  const action = (id: string, name: string, description: string, icon?: string): void =>
    DeskThing.registerAction({ id, name, description, version: '1.1.0', enabled: true, ...(icon ? { icon } : {}) })
  action('cp-volume-up', 'Computer volume up', 'Turns up the volume of the computer')
  action('cp-volume-down', 'Computer volume down', 'Turns down the volume of the computer')
  action('cp-mute', 'Computer mute', 'Mutes the computer')
  action('cp-mic-mute', 'Microphone mute', 'Mutes the microphone')
  action('cp-editor', 'Open panel editor', 'Opens the Control Panel editor on the computer')
  try {
    editor = await startEditor(store, panel, () => send('cp-config', store!.config))
    // The desktop shortcut reads this file, because the port can change.
    writeFileSync(join(dirname(store.file), 'editor-url'), editor.url + '\n')
    console.log(`Control Panel editor: ${editor.url}`)
  } catch (e) { console.error('The editor cannot start:', (e as Error).message) }
}

async function stop(): Promise<void> {
  clearTimeout(idle)
  editor?.server.close()
  editor?.server.closeAllConnections()
  panel?.dispose()
  panel = null
  editor = null
}

const openEditor = async (): Promise<string> => {
  if (!editor) throw new Error('The editor is not running')
  await panel!.backend.open(editor.url)
  return 'Editor is open on your computer'
}

const on = (type: string, fn: (payload: any) => void): void => { DeskThing.on(type as any, ((d: any) => { if (panel) fn(d.payload) }) as any) }
on('cp-hello', (p) => {
  awake()
  if (p?.full) { send('cp-config', store!.config); send('cp-state', panel!.state) }
})
on('cp-press', (p) => attempt(() => panel!.pressTile(String(p?.id))))
on('cp-mute', (p) => attempt(() => panel!.toggleMute(String(p?.target))))
on('cp-volume', (p) => attempt(() => panel!.adjust(String(p?.target), Number(p?.delta))))
on('cp-editor', () => attempt(openEditor))

DeskThing.on(DESKTHING_EVENTS.ACTION, (d: any) => {
  if (!panel) return
  const step = store!.config.dialStep
  const actions: Record<string, () => Promise<string | void>> = {
    'cp-volume-up': () => panel!.adjust('master', step),
    'cp-volume-down': () => panel!.adjust('master', -step),
    'cp-mute': () => panel!.toggleMute('master'),
    'cp-mic-mute': () => panel!.toggleMute('mic'),
    'cp-editor': openEditor
  }
  const fn = actions[d?.payload?.id]
  if (fn) void attempt(fn)
})

DeskThing.on(DESKTHING_EVENTS.START, start)
DeskThing.on(DESKTHING_EVENTS.STOP, stop)
DeskThing.on(DESKTHING_EVENTS.PURGE, stop)
