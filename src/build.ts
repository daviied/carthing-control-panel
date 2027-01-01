import { link } from '#link'
import { BuildView } from '../shared/types'
import { iconSvg } from '../shared/icons'

const send = (op: string, more: object = {}): void => link.send('cp-build', { op, ...more })
const clock = (s: number): string => `${Math.floor(s / 60)}:${('0' + Math.floor(s % 60)).slice(-2)}`
const COLOR: Record<string, string> = { Passed: '#4cd787', Failed: '#ff6b5e', Running: '#ffb02e', Waiting: '#8a929c' }
let box: HTMLElement | null = null
let now: BuildView | null = null
let at = 0
let repo = ''
export const buildOpen = (): boolean => box !== null
const q = (s: string): HTMLElement => box!.querySelector(s) as HTMLElement

export function openBuild(name: string): void {
  if (box) box.parentNode!.removeChild(box)
  repo = name
  now = null
  box = document.createElement('div')
  box.id = 'build'
  box.innerHTML = `<div class="head"><div class="close" role="button" aria-label="Close">${iconSvg('x')}</div><div class="names"><b></b><span></span></div><div class="open" role="button">Open on computer</div></div>
<div class="sum"><b></b><span></span></div><div class="line"><div></div></div><div class="jobs"></div>`
  document.body.appendChild(box)
  q('.close').onclick = closeBuild
  q('.open').onclick = () => send('page')
  send('open', { repo })
  paint()
}
export function closeBuild(): void { if (box) { box.parentNode!.removeChild(box); box = null; send('stop') } }

function paint(): void {
  if (!box) return
  const v = now, more = (Date.now() - at) / 1000, c = (s: string): string => COLOR[s] || '#8a929c'
  q('.names b').textContent = v ? v.repo + (v.branch ? ` · ${v.branch}` : '') : 'GitHub'
  q('.names span').textContent = v ? v.title : ''
  q('.sum b').textContent = v ? v.message || v.status : 'Loading…'
  q('.sum b').style.color = v && !v.message ? c(v.status) : ''
  if (!v) return
  const active = v.status === 'Running' || v.status === 'Waiting', time = v.seconds + (active ? more : 0)
  q('.sum span').textContent = !v.jobs.length ? '' : active && v.usual ? `${clock(time)} of about ${clock(v.usual)}` : clock(time)
  const part = !active ? (v.jobs.length ? 1 : 0) : v.usual ? Math.min(0.97, time / v.usual) : v.part
  q('.line > div').style.transform = `scaleX(${part})`
  q('.line > div').style.background = c(v.status)
  const list = q('.jobs')
  while (list.children.length > v.jobs.length) list.removeChild(list.lastChild!)
  v.jobs.forEach((j, i) => {
    let e = list.children[i] as HTMLElement
    if (!e) { e = document.createElement('div'); e.innerHTML = '<i></i><div><b></b><span></span></div><em></em>'; list.appendChild(e) }
    const run = j.status === 'Running'
    ;(e.querySelector('i') as HTMLElement).style.background = c(j.status)
    e.className = run ? 'run' : ''
    e.querySelector('b')!.textContent = j.name
    e.querySelector('span')!.textContent = (run || j.status === 'Failed') && j.step ? j.step : j.status
    e.querySelector('em')!.textContent = (run && j.total ? `${j.done}/${j.total}  ` : '') + (j.seconds || run ? clock(j.seconds + (run ? more : 0)) : '')
  })
}
link.on('cp-build', (v: BuildView) => { if (box && v.name === repo) { now = v; at = Date.now(); paint() } })
setInterval(paint, 1000)
setInterval(() => { if (box) send('keep', { repo }) }, 3000)
