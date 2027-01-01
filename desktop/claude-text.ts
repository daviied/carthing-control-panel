/** u = the user, t = a task of Claude, for example "Ran 3 commands" */
export type Kind = 'u' | 'p' | 'h' | 'li' | 'code' | 't'
export type Block = [Kind, string]
export interface Chat { blocks: Block[]; busy: boolean; end: boolean }

// The functions findArea, readChat, and describe run in the page. They can use only each other.

/** The area with the chat: the largest area that can scroll. */
export function findArea(): Element {
  const top = document.scrollingElement || document.body, size = (e: Element): number => e.clientHeight * e.clientWidth
  const list = [...document.querySelectorAll('body *')].filter((e) => e.clientWidth > 300 && e.clientHeight > 150 && /auto|scroll/.test(getComputedStyle(e).overflowY) && !e.closest('nav, aside, pre, form, [role="dialog"]')).sort((a, b) => size(b) - size(a))
  if (!list[0] || (size(list[0]) < size(top) * 0.3 && top.scrollHeight > top.clientHeight + 40)) return top
  // A frame around the full page can scroll also. The chat is in the inner one.
  return list.filter((e) => list[0].contains(e) && size(e) > size(list[0]) * 0.55).pop() || list[0]
}

/**
 * Reads the text of a chat. It does not depend on the names in the page: it takes all text in the main area, without
 * buttons and menus. Claude writes its answers as paragraphs, lists, and code. Other short text is a task.
 */
export function readChat(force: boolean): Chat | null {
  const w = window as any
  if (!w.cpWatch) { w.cpWatch = new MutationObserver(() => { w.cpDirty = true }); w.cpWatch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'hidden', 'class'] }); w.cpDirty = true }
  if (!w.cpDirty && !force) return null
  w.cpDirty = false
  const area = findArea(), root = area === document.scrollingElement ? document.querySelector('main, [role="main"]') || document.body : area
  const SKIP = 'nav, aside, footer, form, textarea, input, select, svg, style, script, noscript, [contenteditable="true"], [role="dialog"], [role="menu"], [role="toolbar"], [role="tooltip"], [aria-hidden="true"], [hidden], .sr-only'
  const USER = '[data-testid*="user-message"], [data-message-author-role="user"], [data-role="user"], [class*="user-message"]'
  const BLOCK = /^(P|DIV|UL|OL|LI|H[1-6]|TABLE|THEAD|TBODY|TR|SECTION|ARTICLE|MAIN|HEADER|BLOCKQUOTE|DL|DT|DD|DETAILS|SUMMARY|FIGURE|HR|BUTTON)$/
  const TASK = /^(ran|running|read|reading|edit(ed|ing)?|wrote|writing|creat(ed|ing)|search(ed|ing)|us(ed|ing)|updat(ed|ing)|list(ed|ing)|fetch(ed|ing)|view(ed|ing)|load(ed|ing)|delet(ed|ing)|check(ed|ing)|launch(ed|ing)|thought|thinking|bash|grep|glob|write|task|todo)\b[^.!?]{0,140}$/i
  const blocks: Block[] = []
  let text = ''
  const flush = (kind: Kind): void => {
    const t = text.replace(/[^\S\n]+/g, ' ').replace(/ *\n */g, '\n').trim()
    text = ''
    if (t) blocks.push([kind === 'p' && TASK.test(t) ? 't' : kind, t.slice(0, 6000)])
  }
  const walk = (e: Element, kind: Kind): void => {
    for (const n of e.childNodes) {
      if (n.nodeType === 3) { text += /^pre/.test(getComputedStyle(e).whiteSpace) ? n.nodeValue : n.nodeValue!.replace(/\s+/g, ' '); continue }
      if (n.nodeType !== 1) continue
      const c = n as HTMLElement, tag = c.tagName
      if (c.matches(SKIP) || (c.checkVisibility && !c.checkVisibility())) continue
      if (tag === 'BR') { text += '\n'; continue }
      // A button in a line of text, for example "Copy", is not text. A button on its own can be a task.
      if (tag === 'BUTTON' || c.getAttribute('role') === 'button') {
        const t = (c.innerText || '').replace(/\s+/g, ' ').trim()
        if (kind === 't' && t.length > 12) { flush(kind); text = t; flush('t') }
        continue
      }
      if (tag === 'PRE') { flush(kind); const t = (c.textContent || '').replace(/\s+$/, ''); if (t) blocks.push([kind === 'u' ? 'u' : 'code', t.slice(0, 6000)]); continue }
      if (/^T[DH]$/.test(tag)) { if (text.trim()) text += '  |  '; walk(c, kind); continue }
      const k: Kind = kind === 'u' || c.matches(USER) ? 'u' : /^H[1-6]$/.test(tag) ? 'h' : tag === 'LI' ? 'li' : tag === 'P' || tag === 'TABLE' || tag === 'BLOCKQUOTE' ? (kind === 'li' ? 'li' : 'p') : kind
      // The cells of a table row are one line.
      if (BLOCK.test(tag) && !e.closest('td, th')) {
        flush(kind)
        walk(c, k)
        // Text of the user has no paragraphs, but it keeps its line breaks.
        flush(k === 't' && text.trim().length > 1 && /^(pre-wrap|break-spaces)/.test(getComputedStyle(c).whiteSpace) ? 'u' : k)
      } else walk(c, k)
    }
  }
  walk(root, 't')
  flush('t')
  // A page without paragraphs: the difference is not known, so show all.
  if (!blocks.some(([k]) => k === 'p' || k === 'li' || k === 'h')) for (const b of blocks) if (b[0] === 't') b[0] = 'p'
  return { blocks, busy: !!document.querySelector('button[aria-label*="stop" i]:not([disabled]), [data-is-streaming="true"]'), end: area.scrollHeight - area.clientHeight - area.scrollTop < 80 }
}

/** The structure of the page without its text, to correct the function above after a change of the site. */
export function describe(): string {
  const area = findArea(), out: string[] = [`${location.pathname.replace(/[\w-]{12,}/g, '…')}  ${innerWidth}x${innerHeight}`]
  const walk = (e: Element, depth: number): void => {
    if (out.length > 4000 || depth > 60) return
    const own = [...e.childNodes].filter((n) => n.nodeType === 3).reduce((n, t) => n + t.nodeValue!.trim().length, 0), s = getComputedStyle(e)
    const names = ['role', 'data-testid', 'aria-hidden'].filter((a) => e.hasAttribute(a)).map((a) => `${a}=${e.getAttribute(a)!.slice(0, 40)}`)
    out.push(`${' '.repeat(depth)}${e.tagName.toLowerCase()}${e === area ? ' <<CHAT>>' : ''} ${names.join(' ')} .${(e.getAttribute('class') || '').slice(0, 120)} ${e.clientWidth}x${e.clientHeight}${/auto|scroll/.test(s.overflowY) ? ` scroll=${Math.round(e.scrollTop)}/${e.scrollHeight}` : ''}${own ? ` text=${own} ${s.whiteSpace}` : ''}`)
    if (!/^(svg|script|style|PRE)$/i.test(e.tagName)) for (const c of e.children) walk(c, depth + 1)
  }
  walk(document.body, 0)
  return out.join('\n')
}

/** Code for the page */
export const inPage = (fn: (...a: any[]) => unknown, ...args: unknown[]): string => `(() => { const ${findArea.name} = ${findArea}; return (${fn})(${args.map((a) => JSON.stringify(a)).join(',')}) })()`

/**
 * A long page has only a part of the chat in its memory. This puts a part at the correct place in the text that is known.
 * "end" = the part goes to the end of the chat.
 */
export function join(log: Block[], now: Block[], end: boolean): Block[] {
  if (!log.length || !now.length) return now.length ? now : log
  const same = (a: Block, b: Block): boolean => a[1] === b[1] && a[0] === b[0]
  let best = 0, at = 0
  for (let o = log.length - 1; o > -now.length; o--) {
    let n = 0
    for (let k = Math.max(0, -o); k < now.length && o + k < log.length; k++) if (same(log[o + k], now[k])) n += Math.min(20, now[k][1].length)
    if (n > best) { best = n; at = o }
  }
  // No common text: a different place. At the end, start again from there.
  if (!best) return end ? now : log
  return [...log.slice(0, Math.max(0, at)), ...now, ...(end ? [] : log.slice(Math.max(0, at + now.length)))]
}
