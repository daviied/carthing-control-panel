import { Backend } from './types'
import { linux } from './linux'
import { mac } from './mac'
import { windows } from './windows'

export const createBackend = (): Backend =>
  process.platform === 'win32' ? windows() : process.platform === 'darwin' ? mac() : linux()
