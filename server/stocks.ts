import { Config, Quote } from '../shared/types'

const EVERY = 60000

/** The symbols that the buttons and the macros use */
export const symbolsOf = (c: Config): string[] =>
  [...new Set([...JSON.stringify([c.pages, c.macros]).matchAll(/\bstock(?:_change)?:([A-Za-z0-9.^=-]{1,20})/g)].map((m) => m[1].toUpperCase()))].slice(0, 30)

export function readQuote(d: any): Quote {
  const r = d?.chart?.result?.[0], m = r?.meta, price = m?.regularMarketPrice, before = m?.chartPreviousClose ?? m?.previousClose
  if (typeof price !== 'number') throw new Error(d?.chart?.error?.description || 'No price')
  const line: number[] = (r.indicators?.quote?.[0]?.close || []).filter((x: unknown) => typeof x === 'number')
  const every = Math.ceil(line.length / 100)
  return { price, change: typeof before === 'number' && before ? ((price - before) / before) * 100 : null, line: line.filter((_, i) => i % every === 0 || i === line.length - 1).map((x) => +x.toPrecision(7)) }
}

/** Prices from Yahoo Finance. It has no official API, so this uses the data of the charts on its web page. */
export class Stocks {
  private at = new Map<string, number>()
  private pause = 0
  private busy = false
  constructor(private config: () => Config, private quotes: Record<string, Quote>, private onState: () => void) {}

  async refresh(): Promise<void> {
    if (this.busy || Date.now() < this.pause) return
    this.busy = true
    try {
      const symbols = symbolsOf(this.config())
      for (const s of Object.keys(this.quotes)) if (!symbols.includes(s)) delete this.quotes[s]
      for (const s of this.at.keys()) if (!symbols.includes(s)) this.at.delete(s)
      for (const s of symbols) {
        if (Date.now() - (this.at.get(s) || 0) < EVERY) continue
        this.at.set(s, Date.now())
        const base = process.env.CONTROL_PANEL_YAHOO_URL || 'https://query1.finance.yahoo.com'
        const r = await fetch(`${base}/v8/finance/chart/${encodeURIComponent(s)}?range=1d&interval=5m`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) })
        if (r.status === 429) { this.pause = Date.now() + 5 * EVERY; this.at.delete(s); return console.warn('Yahoo Finance: too many requests. The next try is in 5 minutes.') }
        try { this.quotes[s] = readQuote(await r.json()) } catch (e) {
          if (r.status === 404) delete this.quotes[s] // an unknown symbol
          console.warn(`Yahoo Finance, ${s}:`, (e as Error).message)
        }
        this.onState()
        await new Promise((f) => setTimeout(f, 250))
      }
    } catch (e) { console.warn('Yahoo Finance:', (e as Error).message) } finally { this.busy = false }
  }
}
