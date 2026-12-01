// Lessons that show the official documentation in Prism's own Browser panel: open the guide, find the
// paragraph a step comes from and light it up, follow a link, copy a command. Only the sites a lesson
// names in `docs` may be shown; the lesson Prism's main process refuses any other page too
// (main/lessonRun.ts), so a link that wanders off fails the step instead of showing it.

/** The Browser panel's page. */
export function docsView(): Electron.WebviewTag | null {
  return document.querySelector('webview.browser-view') as Electron.WebviewTag | null
}

export function allowedHost(url: string, docs: string[] | undefined): boolean {
  let host: string
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    host = u.hostname.toLowerCase()
  } catch {
    return false
  }
  return (docs ?? []).some((d) => {
    const p = d.toLowerCase().trim()
    return p.startsWith('*.') ? host === p.slice(2) || host.endsWith(p.slice(1)) : host === p
  })
}

/** Waits for the page to be there and finished loading, up to `ms`. */
export async function settled(ms: number, wanted?: (url: string) => boolean): Promise<Electron.WebviewTag> {
  const until = Date.now() + ms
  for (;;) {
    const wv = docsView()
    try {
      if (wv && !wv.isLoading() && wv.getURL() !== 'about:blank' && (!wanted || wanted(wv.getURL()))) return wv
    } catch {
      /* not attached yet */
    }
    if (Date.now() > until) throw new Error(`the page did not finish loading within ${Math.round(ms / 1000)} seconds`)
    await new Promise((r) => setTimeout(r, 200))
  }
}

/** Runs in the page: clicks away cookie and consent banners, which would cover what the lesson shows. */
const DISMISS = `(() => {
  const words = /^(accept|accept all|allow all|i agree|agree|ok|got it|close|dismiss|reject all|only necessary|continue)$/i
  const banner = (el) => {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      const s = getComputedStyle(e)
      const hint = (e.id + ' ' + e.className).toLowerCase()
      if (s.position === 'fixed' || s.position === 'sticky' || /cookie|consent|gdpr|banner|cmp/.test(hint)) return true
    }
    return false
  }
  let n = 0
  for (const b of document.querySelectorAll('button, a[role=button], [role=button], input[type=button], input[type=submit]')) {
    const t = (b.innerText || b.value || '').trim()
    if (t.length < 40 && words.test(t) && banner(b)) { b.click(); n++ }
  }
  return n
})()`

export async function dismissBanners(wv: Electron.WebviewTag): Promise<void> {
  try {
    if (await wv.executeJavaScript(DISMISS)) await new Promise((r) => setTimeout(r, 500))
  } catch {
    /* a page that will not run it keeps its banner */
  }
}

/** Where something on the page is, in the window's coordinates. */
export interface PageSpot {
  x: number
  y: number
  w: number
  h: number
  href?: string
}

/**
 * Runs in the page: finds the nth place `text` appears (nth = -1 for the nth link), scrolls it smoothly into
 * view, lights it up and dims the rest. Returns where it is once the scrolling has stopped.
 */
const FIND = (text: string, nth: number, link: boolean, badge: string | null): string => `(async () => {
  const want = ${JSON.stringify(text)}.replace(/\\s+/g, ' ').trim().toLowerCase()
  document.getElementById('__prism_light')?.remove()
  document.getElementById('__prism_badge')?.remove()
  let range = null, href
  if (${link}) {
    const links = [...document.querySelectorAll('a[href]')].filter((a) => a.innerText.replace(/\\s+/g, ' ').trim().toLowerCase().includes(want) && a.getClientRects().length)
    const a = links[${nth}]
    if (!a) return null
    range = document.createRange(); range.selectNodeContents(a); href = a.href
  } else {
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    const nodes = []; let flat = ''
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement
      if (!p || /^(script|style|noscript)$/i.test(p.tagName) || !p.getClientRects().length) continue
      nodes.push([n, flat.length]); flat += n.nodeValue.replace(/\\s/g, ' ').toLowerCase()
    }
    const squash = (s) => s.replace(/ +/g, ' ')
    let at = -1, from = 0
    for (let i = 0; i <= ${nth}; i++) { at = flat.indexOf(want, from); if (at < 0) break; from = at + 1 }
    if (at < 0) {
      // spacing differs between the page and the words: try again with runs of spaces counted as one
      const map = []; let s = ''
      for (let i = 0; i < flat.length; i++) { if (flat[i] === ' ' && s.endsWith(' ')) continue; map.push(i); s += flat[i] }
      let j = -1, f = 0
      for (let i = 0; i <= ${nth}; i++) { j = s.indexOf(squash(want), f); if (j < 0) break; f = j + 1 }
      if (j < 0) return null
      at = map[j]; const end = map[j + squash(want).length - 1] + 1
      return place(at, end)
    }
    return place(at, at + want.length)
    function place(a, b) {
      const pos = (k) => { let best = nodes[0]; for (const e of nodes) { if (e[1] <= k) best = e; else break } return [best[0], k - best[1]] }
      const [sn, so] = pos(a), [en, eo] = pos(b - 1)
      range = document.createRange(); range.setStart(sn, so); range.setEnd(en, eo + 1)
      return finish()
    }
  }
  return finish()
  async function finish() {
    const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    for (let last = -1, i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 50)); const y = scrollY; if (y === last) break; last = y }
    const r = range.getBoundingClientRect()
    const light = document.createElement('div')
    light.id = '__prism_light'
    Object.assign(light.style, { position: 'fixed', left: (r.left - 6) + 'px', top: (r.top - 4) + 'px', width: (r.width + 12) + 'px', height: (r.height + 8) + 'px', borderRadius: '6px', boxShadow: '0 0 0 3px rgba(255,140,200,.95), 0 0 0 100vmax rgba(0,0,0,.38)', pointerEvents: 'none', zIndex: 2147483646, transition: 'opacity .3s' })
    document.body.appendChild(light)
    if (${JSON.stringify(badge)}) {
      const b = document.createElement('div')
      b.id = '__prism_badge'; b.textContent = ${JSON.stringify(badge)}
      Object.assign(b.style, { position: 'fixed', left: (r.right + 10) + 'px', top: (r.top - 2) + 'px', padding: '3px 9px', borderRadius: '999px', background: 'rgb(255,140,200)', color: '#1a1020', font: '600 13px system-ui, sans-serif', zIndex: 2147483647, pointerEvents: 'none' })
      document.body.appendChild(b)
    }
    if (!${link}) { const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range) }
    return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height, href })
  }
})()`

/** Finds text (or a link) on the docs page, scrolled to and lit up; null when it is not there. */
export async function findOnPage(wv: Electron.WebviewTag, text: string, nth: number, opts: { link?: boolean; badge?: string } = {}): Promise<PageSpot | null> {
  const raw = (await wv.executeJavaScript(FIND(text, nth, !!opts.link, opts.badge ?? null))) as string | null
  if (!raw) return null
  const p = JSON.parse(raw) as PageSpot
  const box = wv.getBoundingClientRect()
  return { ...p, x: p.x + box.left, y: p.y + box.top }
}

/** Takes the light off the page. */
export async function clearPage(wv: Electron.WebviewTag | null): Promise<void> {
  try {
    await wv?.executeJavaScript("document.getElementById('__prism_light')?.remove(); document.getElementById('__prism_badge')?.remove(); getSelection().removeAllRanges(); 1")
  } catch {
    /* gone */
  }
}
