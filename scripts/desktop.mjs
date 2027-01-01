// Builds the desktop app into dist-desktop/app. With --package it also makes the .deb file (Linux) or the installer (Windows).
import { build } from 'esbuild'
import { build as pack } from 'electron-builder'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'

const version = process.env.VERSION || JSON.parse(readFileSync('package.json', 'utf8')).version // VERSION is for the update test
const out = 'dist-desktop/app'
rmSync('dist-desktop', { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const text = { '.html': 'text', '.svg': 'text' }

// The Car Thing page: one HTML file for Chrome 69, because file:// pages cannot load modules.
const page = await build({ entryPoints: ['src/main.ts'], bundle: true, write: false, outdir: 'x', format: 'iife', target: 'chrome69', minify: true, legalComments: 'none', alias: { '#link': './src/link.socket.ts' } })
const file = (ext) => page.outputFiles.find((f) => f.path.endsWith(ext)).text
writeFileSync(`${out}/screen.html`, readFileSync('src/screen.html', 'utf8')
  .replace('/*CSS*/', () => file('.css')).replace('/*JS*/', () => file('.js').replace(/<\/script/g, '<\\/script')))

await build({ entryPoints: ['desktop/main.ts'], bundle: true, platform: 'node', target: 'node22', format: 'cjs', outfile: `${out}/main.cjs`, external: ['electron', 'bufferutil', 'utf-8-validate'], loader: text })
// The hidden window that copies a video
await build({ entryPoints: ['desktop/capture.ts'], bundle: true, platform: 'browser', target: 'chrome140', format: 'cjs', outfile: `${out}/capture.cjs`, external: ['electron'] })
writeFileSync(`${out}/capture.html`, '<!doctype html><meta charset="utf-8"><title>Car Thing Control Panel: video</title>')
// The browser extension
mkdirSync(`${out}/extension`)
for (const f of ['background.js', 'page.js']) copyFileSync(`extension/${f}`, `${out}/extension/${f}`)
copyFileSync('desktop/icon.png', `${out}/extension/icon.png`)
writeFileSync(`${out}/extension/manifest.json`, JSON.stringify({ ...JSON.parse(readFileSync('extension/manifest.json', 'utf8')), version }, null, 2))
copyFileSync('desktop/icon.png', `${out}/icon.png`)
writeFileSync(`${out}/package.json`, JSON.stringify({
  name: 'carthing-control-panel', desktopName: 'carthing-control-panel.desktop', productName: 'Car Thing Control Panel', version, main: 'main.cjs', private: true,
  description: 'Makes the Spotify Car Thing a control panel for this computer', author: 'Car Thing Control Panel <noreply@localhost>', homepage: 'https://github.com/daviied/carthing-control-panel', license: 'UNLICENSED'
}, null, 2))
console.log('desktop app is in', out)

const windows = process.platform === 'win32'
if (process.argv.includes('--package') && windows) {
  // adb for Windows, from Google
  const r = await fetch('https://dl.google.com/android/repository/platform-tools-latest-windows.zip')
  if (!r.ok) throw new Error(`Cannot download adb: ${r.status}`)
  writeFileSync('dist-desktop/adb.zip', Buffer.from(await r.arrayBuffer()))
  execFileSync('C:\\Windows\\System32\\tar.exe', ['-xf', 'adb.zip'], { cwd: 'dist-desktop' })
}
if (process.argv.includes('--package')) {
  writeFileSync('dist-desktop/after-install.sh', readFileSync('node_modules/app-builder-lib/templates/linux/after-install.tpl', 'utf8') + readFileSync('desktop/after-install.sh', 'utf8'))
  await pack({
    ...(windows ? { win: ['nsis'] } : { linux: ['deb'] }), x64: true, publish: 'never',
    config: {
      appId: 'com.carthing.controlpanel', electronVersion: JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version,
      directories: { app: out, output: 'dist-desktop/release', buildResources: 'desktop' }, npmRebuild: false, ...(process.env.VERSION ? { compression: 'store' } : {}),
      linux: { syncDesktopName: true, executableName: 'carthing-control-panel', category: 'Utility', icon: 'desktop/icon.png', maintainer: 'Car Thing Control Panel', artifactName: 'carthing-control-panel-${version}-${arch}.${ext}' },
      win: {
        icon: 'desktop/icon.png', executableName: 'carthing-control-panel',
        extraResources: [{ from: 'dist-desktop/platform-tools', to: 'adb', filter: ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'libwinpthread-1.dll', 'NOTICE.txt'] }]
      },
      nsis: { oneClick: true, perMachine: false, artifactName: 'carthing-control-panel-${version}-setup.${ext}' },
      electronLanguages: ['en-US'],
      deb: {
        compression: process.env.FAST ? 'gz' : 'xz',
        // apt installs all of these with the app
        depends: ['adb', 'pulseaudio-utils', 'playerctl', 'python3', 'xdotool', 'gnome-screenshot', 'libglib2.0-bin', 'xdg-utils', 'procps', 'pkexec | policykit-1',
          'libgtk-3-0t64 | libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'libatspi2.0-0t64 | libatspi2.0-0', 'libuuid1', 'libsecret-1-0'],
        recommends: ['libayatana-appindicator3-1'],
        afterInstall: 'dist-desktop/after-install.sh',
        fpm: [`${process.cwd()}/desktop/60-carthing-control-panel.rules=/usr/lib/udev/rules.d/60-carthing-control-panel.rules`,
          `${process.cwd()}/desktop/carthing-control-panel.conf=/usr/lib/modules-load.d/carthing-control-panel.conf`]
      }
    }
  })
}
