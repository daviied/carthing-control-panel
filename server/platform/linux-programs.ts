import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { Program } from '../../shared/types'

const dataDirs = (): string[] => [...new Set([
  process.env.XDG_DATA_HOME || `${homedir()}/.local/share`, `${homedir()}/.local/share/flatpak/exports/share`,
  ...(process.env.XDG_DATA_DIRS || '').split(':'), '/usr/local/share', '/usr/share',
  '/var/lib/flatpak/exports/share', '/var/lib/snapd/desktop'
].filter(Boolean).map((d) => d.replace(/\/+$/, '')))]

/** Reads the programs in the app menu: packages, Snap, and Flatpak. */
export async function desktopPrograms(): Promise<(Program & { icon: string })[]> {
  const found = new Map<string, (Program & { icon: string }) | null>()
  for (const dir of dataDirs()) {
    const files = await readdir(`${dir}/applications`, { recursive: true }).catch(() => [] as string[])
    await Promise.all(files.filter((f) => f.endsWith('.desktop')).map(async (f) => {
      const id = f.replace(/\//g, '-')
      if (found.has(id)) return // the first folder wins, as in the desktop
      found.set(id, null)
      const text = await readFile(`${dir}/applications/${f}`, 'utf8').catch(() => '')
      const entry = text.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] || ''
      const get = (k: string): string => entry.match(new RegExp(`^${k}\\s*=\\s*(.*)$`, 'm'))?.[1].trim() || ''
      if (get('Type') !== 'Application' || get('NoDisplay') === 'true' || get('Hidden') === 'true' || !get('Name')) return
      found.set(id, { name: get('Name'), target: `${dir}/applications/${f}`, icon: get('Icon') })
    }))
  }
  return [...found.values()].filter((p) => p !== null)
}

const SIZES = ['128x128', '256x256', '512x512', '96x96', 'scalable', '64x64', '48x48']
export async function findIcon(icon: string): Promise<string | null> {
  if (!icon) return null
  const paths: string[] = []
  if (icon.startsWith('/')) paths.push(icon)
  else {
    const name = icon.replace(/\.(png|svg)$/, '')
    for (const d of dataDirs()) for (const theme of ['Yaru', 'hicolor', 'Adwaita', 'breeze']) for (const s of SIZES)
      paths.push(`${d}/icons/${theme}/${s}/apps/${name}.png`, `${d}/icons/${theme}/${s}/apps/${name}.svg`)
    for (const e of ['png', 'svg']) paths.push(`/usr/share/pixmaps/${name}.${e}`)
  }
  for (const p of paths) {
    const type = p.endsWith('.png') ? 'image/png' : p.endsWith('.svg') ? 'image/svg+xml' : null
    if (!type) continue
    const info = await stat(p).catch(() => null)
    if (info?.isFile() && info.size < 2e6) return `data:${type};base64,${(await readFile(p)).toString('base64')}`
  }
  return null
}
