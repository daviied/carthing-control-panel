import { KEYS } from '../../shared/keys'

/** A virtual keyboard through /dev/uinput. It works on X11 and Wayland and needs only python3. */
export const UINPUT_PY = `
import sys, os, json, time, struct
from fcntl import ioctl
fd = os.open('/dev/uinput', os.O_WRONLY | os.O_NONBLOCK)
ioctl(fd, 0x40045564, 1)
for k in range(1, 249): ioctl(fd, 0x40045565, k)
ioctl(fd, 0x405c5503, struct.pack('<HHHH80sI', 3, 0x1209, 0xc0de, 1, b'Control Panel keyboard', 0))
ioctl(fd, 0x5501)
time.sleep(0.7)  # the desktop needs time to find the new keyboard
def ev(t, c, v): os.write(fd, struct.pack('llHHi', 0, 0, t, c, v))
def key(c, v): ev(1, c, v); ev(0, 0, 0); time.sleep(0.004)
for line in sys.stdin:
    q = json.loads(line)
    try:
        for chord in q['chords']:
            for c in chord: key(c, 1)
            for c in reversed(chord): key(c, 0)
        r = {'id': q['id_'], 'ok': True}
    except Exception as e:
        r = {'id': q['id_'], 'ok': False, 'error': str(e)}
    print(json.dumps(r), flush=True)
`

const SHIFTED: Record<string, string> = {
  '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=',
  '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '~': '`', '<': ',', '>': '.', '?': '/'
}
const NAMED: Record<string, string> = { ' ': 'space', '\n': 'enter', '\t': 'tab' }

/** Text -> key codes for a US keyboard layout. */
export function textChords(text: string): number[][] {
  return [...text.replace(/\r\n/g, '\n')].map((c) => {
    const shift = SHIFTED[c] || (/^[A-Z]$/.test(c) ? c.toLowerCase() : '')
    const row = KEYS[shift || NAMED[c] || c]
    if (!row || (c.length > 1)) throw new Error(`Cannot type "${c}" on this system`)
    return shift ? [42, row[2]] : [row[2]]
  })
}
