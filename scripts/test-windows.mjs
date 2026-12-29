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

// A player with a title, a picture, and a timeline. It plays no sound, because the test computer has no sound card.
writeFileSync(f('player.ps1'), `
$null=[Windows.Media.Playback.MediaPlayer,Windows.Media.Playback,ContentType=WindowsRuntime];$null=[Windows.Media.MediaPlaybackType,Windows.Media,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.RandomAccessStreamReference,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Media.SystemMediaTransportControlsTimelineProperties,Windows.Media,ContentType=WindowsRuntime]
Add-Type -AssemblyName System.Runtime.WindowsRuntime;$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$m=[System.WindowsRuntimeSystemExtensions].GetMethods()|?{$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*1'}|select -First 1
$file=$m.MakeGenericMethod([Windows.Storage.StorageFile]).Invoke($null,@([Windows.Storage.StorageFile]::GetFileFromPathAsync('${join(process.cwd(), 'desktop', 'icon.png')}'))).Result
$p=[Windows.Media.Playback.MediaPlayer]::new();$p.CommandManager.IsEnabled=$false;$c=$p.SystemMediaTransportControls
$c.IsEnabled=$true;$c.IsPlayEnabled=$true;$c.IsPauseEnabled=$true
$u=$c.DisplayUpdater;$u.Type='Music';$u.MusicProperties.Title='Test Song';$u.MusicProperties.Artist='Test Artist'
$u.Thumbnail=[Windows.Storage.Streams.RandomAccessStreamReference]::CreateFromFile($file);$u.Update()
$t=[Windows.Media.SystemMediaTransportControlsTimelineProperties]::new();$t.EndTime=[TimeSpan]::FromSeconds(200);$t.MaxSeekTime=$t.EndTime;$t.Position=[TimeSpan]::FromSeconds(42);$c.UpdateTimelineProperties($t)
$c.PlaybackStatus='Playing';'player status: '+$c.PlaybackStatus;Start-Sleep 60`)
const player = spawn('powershell.exe', [...ps, f('player.ps1')], { stdio: ['ignore', 'inherit', 'inherit'] })
let song = null, last = ''
for (let i = 0; i < 25 && !(song?.artUrl); i++) { await sleep(1000); song = await b.nowPlaying().catch((e) => { last = e.message; return null }) }
console.log('song:', song && { ...song, artUrl: song.artUrl.slice(0, 30) + ` (${song.artUrl.length})` }, last)
player.kill()
assert.equal(last, '', 'the media session gives an error')
assert.equal(song?.title, 'Test Song'); assert.equal(song.duration, 200); assert.ok(song.position >= 42)
assert.ok(song.artUrl.length > 1000, 'no picture'); ok('the media session gives the song and its picture')
b.dispose(); process.exit(0)
