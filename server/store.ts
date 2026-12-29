import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Config } from '../shared/types'
import { cleanConfig, defaultConfig } from '../shared/config'

/** The config is in the home folder, so an app update does not delete it. */
export class Store {
  config: Config
  constructor(public file = process.env.CONTROL_PANEL_CONFIG || join(homedir(), '.deskthing-control-panel', 'config.json')) {
    this.config = this.load()
  }
  private load(): Config {
    if (!existsSync(this.file)) return this.save(defaultConfig())
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'))
      // Version 1 had one function for each button. Keep a copy for an older app.
      if (raw?.version === 1) { copyFileSync(this.file, `${this.file}.v1`); return this.save(raw) }
      return cleanConfig(raw)
    } catch (e) {
      renameSync(this.file, `${this.file}.bad`)
      console.error(`The config was damaged. A copy is in ${this.file}.bad:`, (e as Error).message)
      return this.save(defaultConfig())
    }
  }
  save(raw: unknown): Config {
    this.config = cleanConfig(raw)
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.config, null, 2))
    renameSync(`${this.file}.tmp`, this.file)
    return this.config
  }
}
