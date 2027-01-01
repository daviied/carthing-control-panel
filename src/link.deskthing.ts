import { DeskThing } from '@deskthing/client'
import { DEVICE_CLIENT } from '@deskthing/types'
import { Link } from './link'

// These controls are for the panel. The back button and the settings button keep their DeskThing functions.
DeskThing.overrideKeys(['wheel', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Enter'])

export const link: Link = {
  standalone: false,
  send: (type, payload = {}) => DeskThing.send({ type, payload } as any),
  on(type, fn) {
    // DeskThing has its own music source.
    if (type === 'cp-song') DeskThing.on(DEVICE_CLIENT.MUSIC, ((d: any) => {
      const s = d.payload
      fn(s?.track_name ? { title: s.track_name, artist: s.artist || '', album: s.album || '', playing: !!s.is_playing, position: null, duration: null } : null)
    }) as any)
    else if (type === 'cp-art') DeskThing.on(DEVICE_CLIENT.MUSIC, ((d: any) => fn(d.payload?.thumbnail ? DeskThing.formatImageUrl(d.payload.thumbnail) : '')) as any)
    else DeskThing.on(type as any, ((d: any) => fn(d.payload)) as any)
  },
  onFrame() {},
  onUp() {},
  onDown() {}
}
