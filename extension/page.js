// Runs in a page with a video, only when the Car Thing asks for it.
globalThis.carthing?.stop?.()
globalThis.carthing = (() => {
  let list = [], stop = () => {}
  const all = (root, out = []) => {
    for (const e of root.querySelectorAll('*')) { if (e.localName === 'video') out.push(e); if (e.shadowRoot) all(e.shadowRoot, out) }
    return out
  }
  const fit = (c, w, h, W, H) => { const k = Math.min(W / w, H / h), a = Math.max(2, Math.round(w * k)), b = Math.max(2, Math.round(h * k)); if (c.width !== a || c.height !== b) { c.width = a; c.height = b } }

  function find() {
    list = all(document)
    return list.flatMap((v, n) => {
      // A video with copy protection gives no pictures.
      if (v.readyState < 2 || !v.videoWidth || v.mediaKeys) return []
      try {
        const c = document.createElement('canvas')
        fit(c, v.videoWidth, v.videoHeight, 320, 180)
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
        return [{ n, playing: !v.paused && !v.ended, muted: v.muted || !v.volume, size: v.clientWidth * v.clientHeight, image: c.toDataURL('image/jpeg', 0.7) }]
      } catch { return [] } // from a different site that does not permit it
    })
  }

  function start(n, rate) {
    stop()
    const v = list[n]
    if (!v) throw new Error('No video')
    const port = chrome.runtime.connect(), out = document.createElement('canvas'), ctx = out.getContext('2d', { alpha: false, willReadFrequently: false })
    let live = true, flying = 0, sent = 0, next = null, told = 0
    const quit = stop = () => { if (!live) return; live = false; next?.close(); next = null; for (const t of EVENTS) v.removeEventListener(t, tell); try { port.disconnect() } catch { /* closed */ } }

    /** The Car Thing sets the speed. "next" is always the newest picture. */
    function pump() {
      const now = performance.now()
      if (flying && now - sent > 2000) flying = 0
      if (!live || !next || flying >= (rate > 30 ? 4 : 3) || now - sent < 1000 / rate - 5) return
      const f = next
      next = null
      try {
        const w = f.displayWidth, h = f.displayHeight
        fit(out, w, h, rate > 30 ? 640 : 800, rate > 30 ? 384 : 480)
        ctx.drawImage(f, 0, 0, out.width, out.height)
        f.close()
        sent = now
        flying++
        // convertToBlob() waits for idle time, and a busy page has none.
        const d = out.toDataURL('image/jpeg', rate > 30 ? 0.5 : 0.6)
        port.postMessage({ jpeg: d.slice(d.indexOf(',') + 1) })
      } catch { flying = Math.max(0, flying - 1) }
    }
    const put = (f) => { next?.close(); next = f; pump() }
    const now = () => { try { if (v.videoWidth) { sent = 0; put(new VideoFrame(v, { timestamp: 0 })) } } catch { /* no picture yet */ } }

    const EVENTS = ['play', 'pause', 'seeked', 'timeupdate', 'durationchange']
    const tell = (e) => {
      if (e?.type === 'timeupdate' && performance.now() - told < 900) return
      told = performance.now()
      port.postMessage({ op: 'media', position: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : 0, playing: !v.paused && !v.ended })
      if (e?.type === 'seeked' && v.paused) now()
    }
    for (const t of EVENTS) v.addEventListener(t, tell)
    port.onDisconnect.addListener(quit)
    port.onMessage.addListener((m) => {
      if (m.op === 'ack') { flying = Math.max(0, flying - 1); pump() }
      else if (m.op === 'fresh') { flying = 0; now(); tell() }
      else if (m.op === 'rate') { rate = m.rate; if (v.paused) now() }
      else if (m.op === 'toggle') { if (v.paused) v.play().catch(() => {}); else v.pause() }
      else if (m.op === 'seek' && Number.isFinite(m.to)) v.currentTime = m.to
    })

    void (async () => {
      // The next video in the same player gives a new track.
      while (live) {
        try {
          const track = v.captureStream().getVideoTracks()[0]
          if (track) {
            const r = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
            while (live) { const { done, value } = await r.read(); if (done) break; if (live && !v.paused) put(value); else value.close() }
            track.stop()
          }
        } catch { /* try again */ }
        if (live && !v.isConnected) quit()
        await new Promise((r) => setTimeout(r, 300))
      }
    })()
    now()
    tell()
  }
  return { find, start, stop: () => stop() }
})()
