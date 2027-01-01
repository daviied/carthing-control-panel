// Connects the browser to the Car Thing Control Panel app on this computer. It reads a tab only after
// the user taps "Watch here" on the Car Thing. It sends nothing to other computers.
let ws = null, port = null, retry = 0, watch = false
const say = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)) }

function connect() {
  if (ws) return
  clearTimeout(retry)
  const s = ws = new WebSocket(`ws://127.0.0.1:8899/browser?v=${chrome.runtime.getManifest().version}`)
  s.onmessage = (e) => { if (ws === s) void receive(JSON.parse(e.data)) }
  s.onclose = () => { if (ws !== s) return; ws = null; stop(); retry = setTimeout(connect, 4000) }
}
// The browser stops this script after 30 s without work. The app sends a message each 20 s to prevent that.
chrome.alarms.create('connect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(connect)
chrome.runtime.onStartup.addListener(connect)
chrome.runtime.onInstalled.addListener(connect)
connect()

const late = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r([]), ms))]).catch(() => [])

/** All videos in all tabs. A tab that does not answer is ignored. */
async function find() {
  const tabs = (await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })).filter((t) => !t.discarded)
  return (await Promise.all(tabs.map((t) => late((async () => {
    const target = { tabId: t.id, allFrames: true }
    await chrome.scripting.executeScript({ target, files: ['page.js'] })
    const got = await chrome.scripting.executeScript({ target, func: () => globalThis.carthing?.find() || [] })
    return got.flatMap((f) => (f.result || []).map((v) => ({ ...v, id: `${t.id}:${f.frameId}:${v.n}`, name: t.title || 'Video', audible: !!t.audible && !v.muted })))
  })(), 2000)))).flat()
}

/** Tells the app which Claude chat or GitHub repository is in front, if the user has automatic project buttons. No other pages. */
async function visit() {
  if (!watch) return
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  const url = /^https:\/\/(claude\.ai\/(chat|code)\/[\w-]+|github\.com\/[\w.-]+\/[\w.-]+)/.exec(t?.url || '')?.[0]
  if (url) say({ op: 'visit', url, title: t.title || '' })
}
chrome.tabs.onActivated.addListener(() => void visit())
chrome.tabs.onUpdated.addListener((_id, c) => { if (c.url || c.title) void visit() })

async function receive(m) {
  switch (m.op) {
    case 'ping': watch = !!m.watch; return visit()
    case 'find': return say({ op: 'found', n: m.n, videos: await find() })
    case 'use': {
      stop()
      const [tabId, frame, n] = String(m.id).split(':').map(Number)
      try { await chrome.scripting.executeScript({ target: { tabId, frameIds: [frame] }, func: (n, rate) => globalThis.carthing.start(n, rate), args: [n, m.rate] }) } catch { say({ op: 'end' }) }
      return
    }
    case 'stop': return stop()
    case 'reload': return chrome.runtime.reload()
    case 'ack': case 'rate': case 'toggle': case 'seek': case 'fresh': port?.postMessage(m)
  }
}

function stop() { const p = port; port = null; p?.disconnect() }

chrome.runtime.onConnect.addListener((p) => {
  if (p.sender?.id !== chrome.runtime.id) return
  stop()
  port = p
  p.onMessage.addListener((m) => {
    if (port !== p) return
    if (m.jpeg) { if (ws?.readyState === 1) ws.send(Uint8Array.from(atob(m.jpeg), (c) => c.charCodeAt(0))) } else say(m)
  })
  p.onDisconnect.addListener(() => { if (port === p) { port = null; say({ op: 'end' }) } })
})
