// Checks the Windows functions that need real Windows: program icons, flags, and the media session.
import { build } from 'esbuild'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const dir = mkdtempSync(join(tmpdir(), 'cp-win-')), f = (n) => join(dir, n)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ps = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File']
const ok = (t) => console.log('ok  ', t)
await build({ entryPoints: ['server/platform/windows.ts'], bundle: true, platform: 'node', format: 'esm', outfile: f('win.mjs') })
const b = (await import(pathToFileURL(f('win.mjs')))).windows()

const programs = await b.programs()
let icons = 0
for (const p of programs.slice(0, 5)) if ((await b.programIcon(p.target))?.startsWith('data:image/png')) icons++
assert.ok(icons > 0, 'no icons'); ok(`icons: ${icons} of 5`)

writeFileSync(f('show.mjs'), `import{writeFileSync}from'fs';writeFileSync(${JSON.stringify(f('args.json'))},JSON.stringify(process.argv.slice(2)))`)
writeFileSync(f('lnk.ps1'), `$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('StartMenu')+'\\CP Flag Test.lnk');$s.TargetPath='${process.execPath}';$s.Arguments='"${f('show.mjs')}" --own';$s.Save()`)
execFileSync('powershell.exe', [...ps, f('lnk.ps1')])
await b.launch('shell:AppsFolder\\any.id', 'CP Flag Test', '--profile "My Work"')
for (let i = 0; i < 50 && !existsSync(f('args.json')); i++) await sleep(200)
assert.deepEqual(JSON.parse(readFileSync(f('args.json'), 'utf8')), ['--own', '--profile', 'My Work']); ok('a program starts with flags')

// A small player with a title and a picture
const wav = Buffer.alloc(44 + 8000 * 60, 128); wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
writeFileSync(f('a.wav'), wav)
writeFileSync(f('player.ps1'), `
$null=[Windows.Media.Playback.MediaPlayer,Windows.Media.Playback,ContentType=WindowsRuntime];$null=[Windows.Media.Core.MediaSource,Windows.Media.Core,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.RandomAccessStreamReference,Windows.Storage.Streams,ContentType=WindowsRuntime];$null=[Windows.Media.MediaPlaybackType,Windows.Media,ContentType=WindowsRuntime]
$i=[Windows.Media.Playback.MediaPlaybackItem,Windows.Media.Playback,ContentType=WindowsRuntime]::new([Windows.Media.Core.MediaSource]::CreateFromUri([Uri]'${pathToFileURL(f('a.wav'))}'))
$d=$i.GetDisplayProperties();$d.Type='Music';$d.MusicProperties.Title='Test Song';$d.MusicProperties.Artist='Test Artist'
$d.Thumbnail=[Windows.Storage.Streams.RandomAccessStreamReference]::CreateFromUri([Uri]'${pathToFileURL(join(process.cwd(), 'desktop/icon.png'))}');$i.ApplyDisplayProperties($d)
$p=[Windows.Media.Playback.MediaPlayer]::new();$p.Source=$i;$p.Play();'playing';Start-Sleep 60`)
const player = spawn('powershell.exe', [...ps, f('player.ps1')], { stdio: ['ignore', 'inherit', 'inherit'] })
let song = null, last = ''
for (let i = 0; i < 25 && !(song?.artUrl); i++) { await sleep(1000); song = await b.nowPlaying().catch((e) => { last = e.message; return null }) }
console.log('song:', song && { ...song, artUrl: song.artUrl.slice(0, 30) + ` (${song.artUrl.length})` }, last)
if (song) await b.seek(30).then(() => sleep(1500)).then(() => b.nowPlaying()).then((s) => console.log('after seek:', s?.position), (e) => console.log('seek:', e.message))
player.kill()
assert.equal(last, '', 'the media session gives an error')
if (process.env.REQUIRE_SONG) assert.equal(song?.title, 'Test Song')
b.dispose(); process.exit(0)
