// CI only: sends keys through the real virtual keyboard and reads them back from the kernel.
import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const out = mkdtempSync(tmpdir() + '/keys-') + '/linux.mjs'
await build({ entryPoints: ['server/platform/linux.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out })
process.env.XDG_SESSION_TYPE = 'wayland'
const b = (await import(out)).linux()
await b.hotkey('shift') // starts the keyboard
const dev = execFileSync('sh', ['-c', "grep -l 'Control Panel keyboard' /sys/class/input/event*/device/name | cut -d/ -f5"]).toString().trim()
assert.match(dev, /^event\d+$/)
const reader = spawn('sudo', ['cat', '/dev/input/' + dev])
const chunks = []; reader.stdout.on('data', (d) => chunks.push(d))
await new Promise((r) => setTimeout(r, 800))
await b.hotkey('ctrl+shift+m')
await b.text('Hi!')
await new Promise((r) => setTimeout(r, 500))
const buf = Buffer.concat(chunks), keys = []
for (let i = 0; i + 24 <= buf.length; i += 24) if (buf.readUInt16LE(i + 16) === 1) keys.push(`${buf.readUInt16LE(i + 18)}:${buf.readInt32LE(i + 20)}`)
assert.equal(keys.join(' '), '29:1 42:1 50:1 50:0 42:0 29:0 42:1 35:1 35:0 42:0 23:1 23:0 42:1 2:1 2:0 42:0')
console.log('ok   keys arrive in the kernel')
b.dispose(); execFileSync('sudo', ['pkill', '-f', 'cat /dev/input/' + dev]); process.exit(0)
