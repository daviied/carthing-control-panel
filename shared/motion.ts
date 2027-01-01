/** A part of a picture. All values are from 0 to 1. */
export interface Area { x: number; y: number; w: number; h: number }

export const GRID_W = 200, GRID_H = 120

/** Finds the video in a window: the largest area that changes again and again. The rest of a web page stands still. */
export class MotionFinder {
  private last: Uint8Array | null = null
  private heat = new Uint8Array(GRID_W * GRID_H)
  private count = 0
  private box: [number, number, number, number] | null = null // x0, y0, x1, y1, inclusive
  private since = 0
  /** The search is complete. A later scroll of the page must not change the area. */
  done = false
  area: Area | null = null

  reset(): void { this.last = null; this.heat.fill(0); this.count = 0; this.box = null; this.done = false; this.area = null }

  /** Gets a gray picture of GRID_W x GRID_H. Returns true if the area changed. */
  add(gray: Uint8Array, now: number): boolean {
    if (this.done) return false
    const last = this.last
    this.last = gray
    if (!last) return false
    for (let i = 0; i < gray.length; i++) if (Math.abs(gray[i] - last[i]) > 8 && this.heat[i] < 255) this.heat[i]++
    if (++this.count < 8) return false
    const found = this.largest()
    if (!found) return false
    const b = this.box
    if (!b) this.since = now
    // A still part of the picture can start to move later, so the area grows for some seconds.
    this.box = b ? [Math.min(b[0], found[0]), Math.min(b[1], found[1]), Math.max(b[2], found[2]), Math.max(b[3], found[3])] : found
    if (now - this.since > 5000) this.done = true
    const [x0, y0, x1, y1] = this.grow(this.box, gray), before = JSON.stringify(this.area)
    const w = x1 - x0 + 1, h = y1 - y0 + 1
    // The video is the full window already.
    this.area = w > GRID_W * 0.95 && h > GRID_H * 0.93 ? null : { x: x0 / GRID_W, y: y0 / GRID_H, w: w / GRID_W, h: h / GRID_H }
    return JSON.stringify(this.area) !== before
  }

  private largest(): [number, number, number, number] | null {
    const hot = (i: number): boolean => this.heat[i] >= 2
    // Cells that are close together are one group.
    const near = new Uint8Array(this.heat.length)
    for (let y = 0; y < GRID_H; y++) for (let x = 0; x < GRID_W; x++) if (hot(y * GRID_W + x))
      for (let b = Math.max(0, y - 2); b <= Math.min(GRID_H - 1, y + 2); b++) for (let a = Math.max(0, x - 2); a <= Math.min(GRID_W - 1, x + 2); a++) near[b * GRID_W + a] = 1
    let best: number[] = []
    for (let s = 0; s < near.length; s++) {
      if (near[s] !== 1) continue
      const todo = [s], cells: number[] = []
      near[s] = 2
      while (todo.length) {
        const i = todo.pop()!, x = i % GRID_W
        if (hot(i)) cells.push(i)
        for (const n of [x ? i - 1 : -1, x < GRID_W - 1 ? i + 1 : -1, i - GRID_W, i + GRID_W]) if (n >= 0 && n < near.length && near[n] === 1) { near[n] = 2; todo.push(n) }
      }
      if (cells.length > best.length) best = cells
    }
    if (!best.length) return null
    // Ignore thin parts, for example a progress bar that touches the video.
    const rows = new Uint16Array(GRID_H), cols = new Uint16Array(GRID_W)
    for (const i of best) { rows[Math.floor(i / GRID_W)]++; cols[i % GRID_W]++ }
    const ends = (a: Uint16Array): [number, number] => {
      const min = Math.max(...a) * 0.12
      let from = 0, to = a.length - 1
      while (a[from] < min) from++
      while (a[to] < min) to--
      return [from, to]
    }
    const [x0, x1] = ends(cols), [y0, y1] = ends(rows)
    return (x1 - x0 + 1) * (y1 - y0 + 1) < this.heat.length * 0.05 ? null : [x0, y0, x1, y1]
  }

  /** Adds a still edge of the video, up to the plain border around the player. */
  private grow(box: [number, number, number, number], g: Uint8Array): [number, number, number, number] {
    let [x0, y0, x1, y1] = box
    const plain = (n: number, at: (i: number) => number): boolean => {
      let min = 255, max = 0
      for (let i = 0; i < n; i++) { const v = g[at(i)]; if (v < min) min = v; if (v > max) max = v }
      return max - min < 8
    }
    const row = (y: number): boolean => plain(x1 - x0 + 1, (i) => y * GRID_W + x0 + i), col = (x: number): boolean => plain(y1 - y0 + 1, (i) => (y0 + i) * GRID_W + x)
    const mx = Math.round((x1 - x0) * 0.15), my = Math.round((y1 - y0) * 0.15)
    /** Only if a plain border comes soon. Without one, the edge is not known. */
    const reach = (most: number, isPlain: (d: number) => boolean | null): number => { for (let d = 1; d <= most + 1; d++) { const p = isPlain(d); if (p === null || p) return d - 1 } return 0 }
    const up = reach(my, (d) => (y0 - d < 0 ? null : row(y0 - d))), down = reach(my, (d) => (y1 + d >= GRID_H ? null : row(y1 + d)))
    y0 -= up; y1 += down
    const left = reach(mx, (d) => (x0 - d < 0 ? null : col(x0 - d))), right = reach(mx, (d) => (x1 + d >= GRID_W ? null : col(x1 + d)))
    return [x0 - left, y0, x1 + right, y1]
  }
}
