// Builds the desktop app into dist-desktop/app. With --package it also makes the .deb file.
import { build } from 'esbuild'
import { build as pack } from 'electron-builder'
import { mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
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
copyFileSync('desktop/icon.png', `${out}/icon.png`)
writeFileSync(`${out}/package.json`, JSON.stringify({
  name: 'carthing-control-panel', desktopName: 'carthing-control-panel.desktop', productName: 'Car Thing Control Panel', version, main: 'main.cjs', private: true,
  description: 'Makes the Spotify Car Thing a control panel for this computer', author: 'Car Thing Control Panel <noreply@localhost>', homepage: 'https://github.com/daviied/carthing-control-panel', license: 'UNLICENSED'
}, null, 2))
console.log('desktop app is in', out)

if (process.argv.includes('--package')) {
  writeFileSync('dist-desktop/after-install.sh', readFileSync('node_modules/app-builder-lib/templates/linux/after-install.tpl', 'utf8') + readFileSync('desktop/after-install.sh', 'utf8'))
  await pack({
    linux: ['deb'], x64: true, publish: 'never',
    config: {
      appId: 'com.carthing.controlpanel', electronVersion: JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version,
      directories: { app: out, output: 'dist-desktop/release', buildResources: 'desktop' }, npmRebuild: false,
      linux: { syncDesktopName: true, executableName: 'carthing-control-panel', category: 'Utility', icon: 'desktop/icon.png', maintainer: 'Car Thing Control Panel', artifactName: 'carthing-control-panel-${version}-${arch}.${ext}' },
      electronLanguages: ['en-US'],
      deb: {
        compression: process.env.FAST ? 'gz' : 'xz',
        // apt installs all of these with the app
        depends: ['adb', 'pulseaudio-utils', 'playerctl', 'python3', 'xdotool', 'gnome-screenshot', 'libglib2.0-bin', 'xdg-utils', 'procps',
          'libgtk-3-0t64 | libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'libatspi2.0-0t64 | libatspi2.0-0', 'libuuid1', 'libsecret-1-0'],
        recommends: ['libayatana-appindicator3-1'],
        afterInstall: 'dist-desktop/after-install.sh',
        fpm: [`${process.cwd()}/desktop/60-carthing-control-panel.rules=/usr/lib/udev/rules.d/60-carthing-control-panel.rules`,
          `${process.cwd()}/desktop/carthing-control-panel.conf=/usr/lib/modules-load.d/carthing-control-panel.conf`]
      }
    }
  })
}
