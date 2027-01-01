import { createServer, IncomingMessage, Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { COLORS, DeviceStatus, MAX_PAGES, PAIRS, SLOTS } from '../shared/types'
import { ICONS } from '../shared/icons'
import { KEYS } from '../shared/keys'
import { cleanAction, defaultConfig, preset } from '../shared/config'
import { varList, view } from '../shared/vars'
import { Action } from '../shared/types'
import { Protect } from './protect'
import { Panel } from './panel'
import { Store } from './store'
import html from './editor/index.html'
import icon from '../deskthing/icons/controlpanel.svg'

const MANIFEST = JSON.stringify({
  name: 'Car Thing Control Panel', short_name: 'Control Panel', start_url: '/', display: 'standalone',
  background_color: '#0c0e11', theme_color: '#0c0e11',
  icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }]
})
const ICON = icon.replace('viewBox="0 0 24 24"', 'viewBox="-6 -6 36 36" width="512" height="512"').replace('currentColor', '#ffb02e')
  .replace('<rect', '<rect x="-6" y="-6" width="36" height="36" fill="#0c0e11" stroke="none"/><rect')

const body = (req: IncomingMessage): Promise<any> => new Promise((resolve, reject) => {
  let s = ''
  req.setEncoding('utf8')
  req.on('data', (d) => { s += d; if (s.length > 8e6) { reject(new Error('Too large')); req.destroy() } })
  req.on('end', () => { try { resolve(JSON.parse(s)) } catch { reject(new Error('Bad JSON')) } })
})

export interface DesktopApi {
  status(): DeviceStatus
  set(change: any): Promise<DeviceStatus>
}

/**
 * The editor can run commands on this computer. Thus:
 * - it listens on 127.0.0.1 only
 * - it checks the Host header, to stop DNS rebinding
 * - API calls need a custom header, which other web pages cannot send
 */
export async function startEditor(store: Store, panel: Panel, onChange: () => void, onLive: () => void, desktop: DesktopApi | undefined, protect: Protect, port = 8899): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    const send = (code: number, type: string, data: string): void => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' })
      res.end(data)
    }
    const json = (code: number, data: unknown): void => send(code, 'application/json', JSON.stringify(data))
    try {
      const p = (server.address() as AddressInfo).port
      if (![`127.0.0.1:${p}`, `localhost:${p}`].includes(req.headers.host || '')) return json(403, { error: 'Wrong host' })
      const route = `${req.method} ${(req.url || '/').split('?')[0]}`
      if (route === 'GET /') return send(200, 'text/html; charset=utf-8', html)
      if (route === 'GET /icon.svg') return send(200, 'image/svg+xml', ICON)
      if (route === 'GET /manifest.webmanifest') return send(200, 'application/manifest+json', MANIFEST)
      if (req.headers['x-control-panel'] !== '1') return json(403, { error: 'Missing header' })
      if (route === 'GET /api/state') {
        const [audio, notes] = await Promise.all([
          panel.backend.audio().catch(() => panel.state.audio), panel.backend.notes().catch(() => [])
        ])
        return json(200, { config: store.config, audio, notes, platform: process.platform, icons: ICONS, colors: COLORS, slots: SLOTS, maxPages: MAX_PAGES, pairs: PAIRS, keys: Object.keys(KEYS), vars: varList({ ...panel.state, audio }), device: desktop?.status() || null, protect: protect.status(), github: panel.github.status(), projects: panel.projects.status() })
      }
      if (desktop && route === 'GET /api/device') return json(200, desktop.status())
      if (desktop && route === 'POST /api/device') return json(200, await desktop.set(await body(req)))
      if (route === 'GET /api/protect') return json(200, protect.status())
      if (route === 'POST /api/protect') return json(200, await protect.command(await body(req)))
      if (route === 'GET /api/unifi') return json(200, await panel.network!.list())
      if (route === 'GET /api/github') return json(200, panel.github.status())
      if (route === 'POST /api/github') return json(200, await panel.github.command(await body(req)))
      if (route === 'GET /api/projects') return json(200, panel.projects.status())
      if (route === 'POST /api/projects') return json(200, panel.projects.command(await body(req)))
      if (route === 'GET /api/programs') {
        const list = await panel.backend.programs()
        return json(200, list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })))
      }
      if (route === 'GET /api/program-icon') {
        const target = new URL(req.url!, 'http://localhost').searchParams.get('target') || ''
        return json(200, { icon: await panel.backend.programIcon(target) })
      }
      if (route === 'PUT /api/config') { const c = store.save(await body(req)); onChange(); return json(200, c) }
      if (route === 'POST /api/reset') { const c = store.save(defaultConfig()); onChange(); return json(200, c) }
      if (route === 'GET /api/live') {
        // The look of each button now, for the preview
        onLive()
        const ctx = { state: panel.state, song: panel.song }
        return json(200, Object.fromEntries(store.config.pages.flatMap((p) => p.tiles).map((t) => { const { image, ...v } = view(t, ctx); return [t.id, { ...v, image: !!image }] })))
      }
      if (route === 'POST /api/preset') {
        const p = preset(await body(req))
        return p ? json(200, p) : json(400, { error: 'This preset does not exist' })
      }
      if (route === 'POST /api/test') {
        const list = ((await body(req))?.actions || []).map(cleanAction) as (Action | null)[]
        if (!list.length || list.includes(null)) return json(400, { error: 'There are no valid actions' })
        return json(200, { message: (await panel.runList(list as Action[])) || 'Done' })
      }
      json(404, { error: 'Not found' })
    } catch (e) { json(400, { error: (e as Error).message }) }
  })
  for (let p = port; ; p++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(p, '127.0.0.1', () => { server.off('error', reject); resolve() })
      })
      return { server, url: `http://localhost:${(server.address() as AddressInfo).port}` }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE' || p >= port + 10) throw e
    }
  }
}
