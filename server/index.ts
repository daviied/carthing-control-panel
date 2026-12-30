import { createDeskThing } from '@deskthing/server'
import { DESKTHING_EVENTS } from '@deskthing/types'
import { Core } from './core'

const DeskThing = createDeskThing()
let core: Core | null = null

async function start(): Promise<void> {
  if (core) return
  core = new Core({ send: (type, payload) => DeskThing.send({ type, payload } as any) })
  const action = (id: string, name: string, description: string): void =>
    DeskThing.registerAction({ id, name, description, version: '2.2.0', enabled: true })
  action('cp-volume-up', 'Computer volume up', 'Turns up the volume of the computer')
  action('cp-volume-down', 'Computer volume down', 'Turns down the volume of the computer')
  action('cp-mute', 'Computer mute', 'Mutes the computer')
  action('cp-mic-mute', 'Microphone mute', 'Mutes the microphone')
  action('cp-editor', 'Open panel editor', 'Opens the Control Panel editor on the computer')
  try { await core.start() } catch (e) { console.error('The editor cannot start:', (e as Error).message) }
}
async function stop(): Promise<void> {
  core?.stop()
  core = null
}

for (const type of ['cp-hello', 'cp-press', 'cp-mute', 'cp-volume', 'cp-editor', 'cp-cam-get', 'cp-cam-open', 'cp-ptz'])
  DeskThing.on(type as any, ((d: any) => core?.receive(type, d.payload)) as any)

DeskThing.on(DESKTHING_EVENTS.ACTION, (d: any) => {
  if (!core) return
  const { panel, store } = core
  const actions: Record<string, () => Promise<string | void>> = {
    'cp-volume-up': () => panel.adjust('master', store.config.dialStep),
    'cp-volume-down': () => panel.adjust('master', -store.config.dialStep),
    'cp-mute': () => panel.toggleMute('master'),
    'cp-mic-mute': () => panel.toggleMute('mic'),
    'cp-editor': () => core!.openEditor()
  }
  const fn = actions[d?.payload?.id]
  if (fn) void core.attempt(fn)
})

DeskThing.on(DESKTHING_EVENTS.START, start)
DeskThing.on(DESKTHING_EVENTS.STOP, stop)
DeskThing.on(DESKTHING_EVENTS.PURGE, stop)
