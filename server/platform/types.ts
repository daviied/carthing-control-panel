import { AudioState, MediaCmd, Program, Song, SysState, Target } from '../../shared/types'

export interface Backend {
  audio(): Promise<AudioState>
  setVolume(target: Target, volume: number): Promise<void>
  setMute(target: Target, muted: boolean): Promise<void>
  setOutput(id: string): Promise<void>
  media(cmd: MediaCmd): Promise<void>
  nowPlaying(): Promise<Song | null>
  seek(seconds: number): Promise<void>
  hotkey(combo: string): Promise<void>
  text(text: string): Promise<void>
  open(target: string): Promise<void>
  /** Starts an installed program with extra flags */
  launch(target: string, name: string, args: string): Promise<void>
  /** Installed programs. Each target works with open(). */
  programs(): Promise<Program[]>
  /** Data URL (PNG or SVG), or null */
  programIcon(target: string): Promise<string | null>
  command(command: string): Promise<void>
  lock(): Promise<void>
  sleep(): Promise<void>
  screenshot(): Promise<void>
  gpu(): Promise<number | null>
  temp(): Promise<number | null>
  /** Total bytes received and sent since boot */
  net(): Promise<{ rx: number; tx: number } | null>
  ram(): Promise<SysState['ram']>
  /** Missing tools that the user can install. Shown in the editor. */
  notes(): Promise<string[]>
  dispose(): void
}
