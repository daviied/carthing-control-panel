import { exec, execFile, spawn } from 'node:child_process'
import { totalmem, freemem } from 'node:os'

// GUI apps on macOS and Linux do not get the shell PATH.
export const env = (): NodeJS.ProcessEnv => {
  const e = { ...process.env, LC_ALL: 'C.UTF-8' } as NodeJS.ProcessEnv
  if (process.platform !== 'win32') e.PATH = `${e.PATH || '/usr/bin:/bin'}:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin`
  if (e.APPIMAGE) delete e.LD_LIBRARY_PATH // DeskThing AppImage libraries break system tools
  return e
}

export function run(cmd: string, args: string[], timeout = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, env: env(), windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout)
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(`${cmd} is not installed`))
      reject(new Error((stderr || err.message).trim().split('\n').pop() || `${cmd} failed`))
    })
  })
}

/** Splits flags like a shell: spaces, 'single' and "double" quotes, and backslash. Nothing else is special. */
export function splitArgs(text: string): string[] {
  const out: string[] = []
  let cur = '', open = false, quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && '"\\$`'.includes(text[i + 1] || ' ')) cur += text[++i]
      else cur += c
    } else if (c === '"' || c === "'") { quote = c; open = true }
    else if (c === '\\' && i + 1 < text.length) { cur += text[++i]; open = true }
    else if (/\s/.test(c)) { if (open) out.push(cur); cur = ''; open = false }
    else { cur += c; open = true }
  }
  if (quote) throw new Error(`The flags have an open quote: ${quote}`)
  if (open) out.push(cur)
  return out
}

/** Starts a program that stays open when this app stops. Fails if the program fails in the first second. */
export function start(cmd: string, args: string[], what = cmd, cwd?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', env: userEnv(), cwd })
    child.on('error', () => reject(new Error(`Cannot start ${cmd}`)))
    const timer = setTimeout(resolve, 1000)
    child.on('exit', (c) => { clearTimeout(timer); c ? reject(new Error(`Cannot open ${what}`)) : resolve() })
    child.unref()
  })
}

/** Environment for programs that the user sees. They keep the language of the user. */
export const userEnv = (): NodeJS.ProcessEnv => {
  const e = env()
  if (process.env.LC_ALL) e.LC_ALL = process.env.LC_ALL
  else delete e.LC_ALL
  delete e.CHROME_DESKTOP // Electron sets it, and it confuses other programs
  return e
}

/** Runs a user command in the shell. Fails only if the command stops with an error in the first second. */
export function shell(command: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { shell: true, detached: process.platform !== 'win32', stdio: 'ignore', windowsHide: true, env: userEnv() })
    const timer = setTimeout(resolve, 1000)
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    child.on('exit', (code) => {
      clearTimeout(timer)
      code ? reject(new Error(`Command stopped with code ${code}`)) : resolve()
    })
    child.unref()
  })
}

/** Runs a user command and returns the start of its output. */
export function output(command: string): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(command, { timeout: 10000, env: userEnv(), windowsHide: true, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const text = stdout.trim().split(/\r?\n/).slice(0, 3).join('\n').slice(0, 200)
      if (err && !text) return reject(new Error(err.killed ? 'The command takes too long' : stderr.trim().split('\n').pop() || 'The command failed'))
      resolve(text)
    })
  })
}

export const nvidiaGpu = async (): Promise<number> => {
  const out = await run('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], 3000)
  const n = parseInt(out, 10)
  if (isNaN(n)) throw new Error('No GPU data')
  return n
}

export const osRam = async (): Promise<number> => Math.round((1 - freemem() / totalmem()) * 100)
export const pct = (n: number): number => Math.max(0, Math.min(100, Math.round(n)))
