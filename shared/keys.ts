/** Key name -> [Windows VK, macOS key code, Linux evdev code, X11 keysym]. -1 = not available. */
type Row = [number, number, number, string]
export const KEYS: Record<string, Row> = {
  enter: [0x0d, 36, 28, 'Return'], esc: [0x1b, 53, 1, 'Escape'], tab: [0x09, 48, 15, 'Tab'], space: [0x20, 49, 57, 'space'],
  backspace: [0x08, 51, 14, 'BackSpace'], delete: [0x2e, 117, 111, 'Delete'], insert: [0x2d, 114, 110, 'Insert'],
  home: [0x24, 115, 102, 'Home'], end: [0x23, 119, 107, 'End'], pageup: [0x21, 116, 104, 'Prior'], pagedown: [0x22, 121, 109, 'Next'],
  up: [0x26, 126, 103, 'Up'], down: [0x28, 125, 108, 'Down'], left: [0x25, 123, 105, 'Left'], right: [0x27, 124, 106, 'Right'],
  printscreen: [0x2c, -1, 99, 'Print'], capslock: [0x14, 57, 58, 'Caps_Lock'],
  '-': [0xbd, 27, 12, 'minus'], '=': [0xbb, 24, 13, 'equal'], '[': [0xdb, 33, 26, 'bracketleft'], ']': [0xdd, 30, 27, 'bracketright'],
  '\\': [0xdc, 42, 43, 'backslash'], ';': [0xba, 41, 39, 'semicolon'], "'": [0xde, 39, 40, 'apostrophe'], '`': [0xc0, 50, 41, 'grave'],
  ',': [0xbc, 43, 51, 'comma'], '.': [0xbe, 47, 52, 'period'], '/': [0xbf, 44, 53, 'slash']
}
const macLetters = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6]
const evLetters = [30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50, 49, 24, 25, 16, 19, 31, 20, 22, 47, 17, 45, 21, 44]
macLetters.forEach((mac, i) => { const c = String.fromCharCode(97 + i); KEYS[c] = [65 + i, mac, evLetters[i], c] })
const macDigits = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25]
macDigits.forEach((mac, i) => { KEYS[String(i)] = [48 + i, mac, i === 0 ? 11 : i + 1, String(i)] })
const macF = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90]
for (let i = 1; i <= 24; i++) {
  KEYS['f' + i] = [0x6f + i, macF[i - 1] ?? -1, i <= 10 ? 58 + i : i <= 12 ? 76 + i : 170 + i, 'F' + i]
}

export type Mod = 'ctrl' | 'alt' | 'shift' | 'meta'
const ALIASES: Record<string, string> = {
  control: 'ctrl', option: 'alt', opt: 'alt', cmd: 'meta', command: 'meta', win: 'meta', windows: 'meta', super: 'meta',
  escape: 'esc', return: 'enter', del: 'delete', ins: 'insert', pgup: 'pageup', pgdn: 'pagedown', plus: '=', minus: '-'
}

/** "ctrl+shift+m" -> modifiers and key. "mod" is Cmd on macOS and Ctrl on Windows and Linux. */
export function parseCombo(combo: string, mac: boolean): { mods: Mod[]; key: string | null } {
  const mods: Mod[] = []
  let key: string | null = null
  for (const part of combo.toLowerCase().split('+').map((p) => p.trim()).filter(Boolean)) {
    const name = part === 'mod' ? (mac ? 'meta' : 'ctrl') : ALIASES[part] || part
    if (name === 'ctrl' || name === 'alt' || name === 'shift' || name === 'meta') { if (!mods.includes(name)) mods.push(name) }
    else if (KEYS[name]) {
      if (key) throw new Error(`Use only one main key: "${combo}"`)
      key = name
    } else throw new Error(`Unknown key: "${part}"`)
  }
  if (!key && mods.length === 0) throw new Error('No key is set')
  return { mods, key }
}
