/** The connection between the screen and the computer. */
export interface Link {
  standalone: boolean
  send(type: string, payload?: unknown): void
  on(type: string, fn: (payload: any) => void): void
  /** Pictures of a video */
  onFrame(fn: (jpeg: Blob) => void): void
  onUp(fn: () => void): void
  onDown(fn: (down: boolean) => void): void
}
