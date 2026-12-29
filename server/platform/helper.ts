import { ChildProcess, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { env } from './run'

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

/** A process that stays open and answers one JSON line for each request. */
export class Helper {
  private child: ChildProcess | null = null
  private pending = new Map<number, Pending>()
  private next = 1
  constructor(private cmd: string, private args: string[], private name: string) {}

  private start(): ChildProcess {
    if (this.child) return this.child
    const child = spawn(this.cmd, this.args, { windowsHide: true, env: env() })
    let stderr = ''
    child.stderr!.on('data', (d) => { stderr = (stderr + d).slice(-500) })
    child.stdin!.on('error', () => {})
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let msg: any
      try { msg = JSON.parse(line) } catch { return }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error))
    })
    const end = (err?: Error): void => {
      if (this.child !== child) return
      this.child = null
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(err?.message || stderr.trim().split('\n').pop() || `${this.name} stopped`)) }
      this.pending.clear()
    }
    child.on('error', end)
    child.on('exit', () => end())
    return (this.child = child)
  }

  call(op: string, args: object = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = this.next++
      const child = this.start()
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.name} did not answer`))
        child.kill() // The next call starts a new helper.
      }, 20000)
      this.pending.set(id, { resolve, reject, timer })
      // ASCII only, so the console code page has no effect.
      const json = JSON.stringify({ ...args, op, id_: id }).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      child.stdin!.write(json + '\n')
    })
  }
  dispose(): void { this.child?.stdin?.end(); this.child?.kill(); }
}
