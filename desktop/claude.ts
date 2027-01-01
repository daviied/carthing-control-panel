import { BrowserWindow, Menu, session } from 'electron'
import { randomBytes } from 'node:crypto'
import { ClaudeState, ClaudeStatus, ClaudeText } from '../shared/types'
import { Chat, readChat } from './claude-text'

export interface ClaudeSettings { chats: { id: string; url: string; name: string; named?: boolean }[]; picture?: boolean }
export const claudeDefaults = (): ClaudeSettings => ({ chats: [] })

const SITE = process.env.CONTROL_PANEL_CLAUDE_URL || 'https://claude.ai'
const PARTITION = 'persist:claude'
const W = 736, H = 480 // less than 768, so the page uses its phone layout

// The chat is in the largest area that scrolls.
const AREA = `[document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => e && e.scrollHeight > e.clientHeight + 40 && e.clientWidth > 300 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY))).sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0]`

interface Options { settings: ClaudeSettings; save: () => void; send: (s: ClaudeState) => void; text: (t: ClaudeText) => void; frame: (jpeg: Buffer) => void; icon: string; notify: (text: string) => void; auto: () => ({ id: string; url: string; name: string } | null)[]; visit: (url: string, title: string) => void }

/**
 * Shows Claude chats on the Car Thing. There is no official interface for the chats of claude.ai, so this opens the
 * web page in a window of this app. The user signs in there. The Car Thing gets the text or pictures of the page, and can only scroll.
 */
export class Claude {
  private main: BrowserWindow | null = null // to sign in and to select chats
  private view: BrowserWindow | null = null // hidden, for the Car Thing
  private state: ClaudeState = { state: 'off', chats: [] }
  private heard = 0
  private follow = true
  private image: Electron.NativeImage | null = null
  private flying = 0
  private sent = 0
  private timers = [
    setInterval(() => { if (this.view && Date.now() - this.heard > 12000) this.stop() }, 2000),
    setInterval(() => { if (this.flying && Date.now() - this.sent > 2000) this.flying = 0; this.pump() }, 50),
    setInterval(() => { if (this.follow && this.state.state === 'on') this.toEnd() }, 700),
    setInterval(() => void this.read(), 400)
  ]
  private ready = false
  private picture = false
  private blocks: Chat['blocks'] = [] // the text on the Car Thing
  private busy = false
  private empty = 0 // since when the page has no text
  private reading = false

  constructor(private o: Options) {}

  status(): ClaudeStatus { return { chats: this.o.settings.chats.map(({ id, name }) => ({ id, name })) } }
  /** The chats of the user, and then the chats of the automatic projects */
  private all(): ClaudeSettings['chats'] { const { chats } = this.o.settings; return [...chats, ...this.o.auto().flatMap((c) => (c && !chats.some((x) => x.url === c.url) ? c : []))] }
  private list(): { id: string; name: string }[] { return this.all().map(({ id, name }) => ({ id, name })) }

  /** Accepts only pages of claude.ai. */
  private clean(url: unknown): string | null {
    try { const u = new URL(String(url).trim()); return u.origin === new URL(SITE).origin && u.pathname.length > 1 && !/^\/(login|logout|new|recents|projects|settings|code)?\/?$/.test(u.pathname) ? u.origin + u.pathname : null } catch { return null }
  }
  private title(t: string): string { return t.replace(/\s*[-|–—·]\s*Claude( Code)?\s*$/i, '').trim().slice(0, 60) }

  // ---- from the editor
  async command(c: any): Promise<void> {
    const { chats } = this.o.settings
    if (c?.op === 'open') return this.open()
    if (c?.op === 'add') this.add(c.url, '')
    else if (c?.op === 'remove') this.o.settings.chats = chats.filter((x) => x.id !== c.id)
    else if (c?.op === 'rename') { const x = chats.find((y) => y.id === c.id), n = String(c.name || '').trim().slice(0, 60); if (x && n) { x.name = n; x.named = true } }
    this.o.save()
    if (this.state.state !== 'off') this.set({ ...this.state })
  }
  private add(link: unknown, name: string): string {
    const url = this.clean(link), { chats } = this.o.settings
    if (!url) throw new Error('This is not a link to a Claude chat. Example: https://claude.ai/chat/…')
    const old = chats.find((c) => c.url === url)
    if (old) return old.name
    if (chats.length >= 20) throw new Error('The list is full. Remove a chat first.')
    const chat = { id: randomBytes(4).toString('hex'), url, name: name || `Chat ${chats.length + 1}` }
    chats.push(chat)
    this.o.save()
    return chat.name
  }

  private session(): Electron.Session {
    const ses = session.fromPartition(PARTITION)
    if (!this.ready) { this.ready = true; ses.setPermissionRequestHandler((_w, p, done) => done(p === 'clipboard-sanitized-write')) }
    return ses
  }
  private open(): void {
    if (this.main) { this.main.show(); this.main.focus(); return }
    const win = this.main = new BrowserWindow({ width: 1100, height: 850, icon: this.o.icon, title: 'Claude', webPreferences: { session: this.session(), contextIsolation: true, nodeIntegration: false, sandbox: true } })
    const addThis = (): void => { try { const name = this.add(win.webContents.getURL(), this.title(win.webContents.getTitle())); this.o.notify(`"${name}" is on the Car Thing list.`) } catch { this.o.notify('Open a chat first. Then add it.') } }
    win.setMenu(Menu.buildFromTemplate([
      { label: 'Add this chat to the Car Thing', click: addThis },
      { label: 'Page', submenu: [{ label: 'Back', click: () => win.webContents.navigationHistory.goBack() }, { role: 'reload' }, { role: 'copy' }, { role: 'paste' }] }
    ]))
    // Sign-in services open in a small window. It uses the same rules.
    win.webContents.setWindowOpenHandler(({ url }) => (/^https:/.test(url) ? { action: 'allow', overrideBrowserWindowOptions: { width: 600, height: 750, autoHideMenuBar: true } } : { action: 'deny' }))
    win.webContents.on('page-title-updated', (_e, title) => this.o.visit(win.webContents.getURL(), title))
    win.on('closed', () => { this.main = null })
    void win.loadURL(SITE).catch(() => {})
  }

  // ---- from the Car Thing
  private set(s: Omit<ClaudeState, 'chats'>): void { this.state = { ...s, chats: this.list() }; this.o.send(this.state) }

  receive(p: any): void {
    this.heard = Date.now()
    switch (p?.op) {
      case 'open': {
        const chats = this.all(), chat = chats.find((c) => c.id === p.id) || this.o.auto().find((c) => c?.id === p.id) || (!p.id && chats.length === 1 ? chats[0] : null)
        if (chat) return this.show(chat)
        this.close()
        return this.set({ state: 'list', message: chats.length ? '' : 'Add a chat first: open "Claude chats" in the editor on your computer.' })
      }
      case 'list': this.close(); return this.set({ state: 'list' })
      case 'ack': this.flying = Math.max(0, this.flying - 1); return this.pump()
      case 'scroll': {
        const y = Math.max(-2000, Math.min(2000, Number(p.y) || 0))
        if (y < 0) this.follow = false
        if (y && this.view) void this.view.webContents.executeJavaScript(`(() => { const e = ${AREA}; if (!e) return true; e.scrollTop += ${y}; return e.scrollHeight - e.clientHeight - e.scrollTop < 30 })()`).then((end) => { if (end && y > 0) this.follow = true; this.tell() }).catch(() => {})
        return
      }
      case 'end': this.follow = true; this.toEnd(); return this.tell()
      case 'reload': this.follow = true; this.view?.webContents.reload(); return
      case 'picture':
        this.picture = this.o.settings.picture = !!p.on
        this.o.save()
        return this.mode()
      case 'keep':
        if (p.fresh || this.state.state === 'off') this.o.send(this.state)
        if (p.fresh) { this.flying = 0; this.view?.webContents.invalidate(); this.blocks = []; void this.read(true) }
        return
      case 'stop': return this.stop()
    }
  }
  private tell(): void { if (this.state.state === 'on' && this.state.follow !== this.follow) this.set({ ...this.state, follow: this.follow }) }
  private toEnd(): void { void this.view?.webContents.executeJavaScript(`(() => { const e = ${AREA}; if (e) e.scrollTop = e.scrollHeight })()`).catch(() => {}) }

  private mode(): void {
    this.blocks = []
    this.empty = Date.now()
    if (this.state.state === 'on') this.set({ ...this.state, picture: this.picture })
    this.view?.webContents.invalidate()
    void this.read(true)
  }
  /** Sends only the text that is new. */
  private async read(all = false): Promise<void> {
    const wc = this.view?.webContents
    if (!wc || this.picture || this.state.state !== 'on' || (this.reading && !all)) return
    this.reading = true
    try {
      // A separate world: the scripts of the page do not see this.
      const c = await wc.executeJavaScriptInIsolatedWorld(990, [{ code: `(${readChat})(${all})` }]) as Chat | null
      if (this.view?.webContents !== wc || this.picture) return
      if (c?.blocks.length) this.empty = 0
      else if (c || this.empty) {
        // If the site changes too much, show the picture.
        if (!this.empty) this.empty = Date.now()
        else if (Date.now() - this.empty > 12000) { this.picture = true; return this.mode() }
      }
      if (!c) return
      // A very long chat: keep the end, and cut in large parts so that the start does not move each time.
      const now = c.blocks.slice(Math.max(0, Math.ceil((c.blocks.length - 600) / 200) * 200)), old = this.blocks
      let from = 0
      while (from < now.length && from < old.length && now[from][0] === old[from][0] && now[from][1] === old[from][1]) from++
      if (!all && from === now.length && from === old.length && c.busy === this.busy) return
      this.blocks = now
      this.busy = c.busy
      if (all) from = 0
      this.o.text({ from, blocks: now.slice(from), busy: c.busy })
    } catch { /* the page loads now */ } finally { this.reading = false }
  }

  private show(chat: ClaudeSettings['chats'][0]): void {
    this.close()
    this.follow = true
    this.picture = !!this.o.settings.picture
    this.blocks = []
    this.empty = 0
    this.set({ state: 'loading', id: chat.id, name: chat.name })
    const win = this.view = new BrowserWindow({ show: false, width: W, height: H, useContentSize: true, webPreferences: { session: this.session(), offscreen: true, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } })
    const wc = win.webContents, current = (): boolean => this.view === win
    wc.setAudioMuted(true)
    wc.setFrameRate(15)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-navigate', (e) => { if (new URL(e.url).origin !== new URL(SITE).origin) e.preventDefault() })
    wc.on('paint', (_e, _dirty, image) => { if (current() && this.picture && this.state.state === 'on') { this.image = image; this.pump() } })
    wc.on('page-title-updated', (_e, t) => {
      const name = this.title(t)
      if (!current() || chat.named || !name || /^claude$/i.test(name) || name === chat.name) return
      chat.name = name
      this.o.save()
      this.set({ ...this.state, name })
    })
    const check = (): void => {
      if (!current()) return
      // The site opens its sign-in page if there is no session.
      if (/^\/(login|logout)/.test(new URL(wc.getURL()).pathname)) return this.fail('Sign in to Claude first: open "Claude chats" in the editor on your computer.')
      if (this.state.state !== 'on') this.set({ ...this.state, state: 'on', follow: this.follow, picture: this.picture })
      void this.read(true)
      wc.invalidate()
    }
    wc.on('dom-ready', () => { void wc.insertCSS('::-webkit-scrollbar { width: 0 !important; height: 0 !important }').catch(() => {}) })
    wc.on('did-finish-load', check)
    wc.on('did-navigate-in-page', (_e, _u, top) => { if (top) check() })
    wc.on('did-fail-load', (_e, code, _d, _u, top) => { if (top && code !== -3 && current()) this.fail('claude.ai does not answer. Check the Internet connection.') })
    wc.on('render-process-gone', () => { if (current()) this.fail('The chat page stopped') })
    void win.loadURL(chat.url).catch(() => {})
  }
  private fail(message: string): void { this.close(); this.set({ state: 'list', message }) }

  private pump(): void {
    if (!this.image || this.flying > 1 || Date.now() - this.sent < 60) return
    const image = this.image
    this.image = null
    this.flying++
    this.sent = Date.now()
    this.o.frame(image.toJPEG(82))
  }
  private close(): void { const w = this.view; this.view = null; this.image = null; this.flying = 0; w?.destroy() }
  stop(): void { this.close(); this.set({ state: 'off' }) }
  dispose(): void { this.timers.forEach(clearInterval); this.close() }
}
