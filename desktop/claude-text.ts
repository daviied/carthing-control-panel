export type Kind = 'u' | 'p' | 'h' | 'li' | 'code'
export interface Chat { blocks: [Kind, string][]; busy: boolean }

/**
 * Reads the text of a chat from the page. It runs in the page, so it can use nothing from this file.
 * It does not depend on the names in the page: it takes all text in the main area, without buttons and menus.
 */
export function readChat(force: boolean): Chat | null {
  const w = window as any
  if (!w.cpWatch) { w.cpWatch = new MutationObserver(() => { w.cpDirty = true }); w.cpWatch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'hidden', 'class'] }); w.cpDirty = true }
  if (!w.cpDirty && !force) return null
  w.cpDirty = false
  const top = document.scrollingElement!
  const area = [top, ...document.querySelectorAll('main, main *, [role="main"] *, body > div *')].filter((e) => e.scrollHeight > e.clientHeight + 40 && e.clientWidth > 300 && (e === top || /auto|scroll/.test(getComputedStyle(e).overflowY)) && !e.closest('nav, aside, pre'))
    .sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0]
  const root = area && area !== top ? area : document.querySelector('main, [role="main"]') || document.body
  const SKIP = 'nav, aside, footer, form, button, [role="button"], textarea, input, select, svg, style, script, noscript, [contenteditable="true"], [role="dialog"], [role="menu"], [role="toolbar"], [role="tooltip"], [aria-hidden="true"], [hidden], .sr-only'
  const USER = '[data-testid*="user-message"], [data-message-author-role="user"], [data-role="user"], [class*="user-message"]'
  const BLOCK = /^(P|DIV|UL|OL|LI|H[1-6]|TABLE|THEAD|TBODY|TR|SECTION|ARTICLE|MAIN|HEADER|BLOCKQUOTE|DL|DT|DD|DETAILS|SUMMARY|FIGURE|HR)$/
  const blocks: [Kind, string][] = []
  let text = ''
  const flush = (kind: Kind): void => { const t = text.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').trim(); text = ''; if (t) blocks.push([kind, t.slice(0, 6000)]) }
  const walk = (e: Element, kind: Kind, user: boolean): void => {
    for (const n of e.childNodes) {
      if (n.nodeType === 3) { text += n.nodeValue!.replace(/\s+/g, ' '); continue }
      if (n.nodeType !== 1) continue
      const c = n as HTMLElement
      if (c.matches(SKIP) || (c.checkVisibility && !c.checkVisibility())) continue
      if (c.tagName === 'BR') { text += '\n'; continue }
      if (c.tagName === 'PRE') { flush(kind); const t = (c.textContent || '').replace(/\s+$/, ''); if (t) blocks.push(['code', t.slice(0, 6000)]); continue }
      if (/^T[DH]$/.test(c.tagName)) { if (text.trim()) text += '  |  '; walk(c, kind, user); continue }
      const own = user || c.matches(USER), k: Kind = own ? 'u' : /^H[1-6]$/.test(c.tagName) ? 'h' : c.tagName === 'LI' ? 'li' : kind
      // The cells of a table row are one line.
      if (BLOCK.test(c.tagName) && !e.closest('td, th')) { flush(kind); walk(c, k, own); flush(k) } else walk(c, k, own)
    }
  }
  walk(root, 'p', false)
  flush('p')
  return { blocks, busy: !!document.querySelector('button[aria-label*="stop" i]:not([disabled]), [data-is-streaming="true"]') }
}
