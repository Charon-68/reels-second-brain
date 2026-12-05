import DOMPurify from 'dompurify'
import { marked } from 'marked'

marked.setOptions({ gfm: true, breaks: true })

const WIKI = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** Obsidian-flavoured note → safe HTML. Wikilinks become in-app links; embeds are dropped. */
export function renderNote(md: string, known: Set<string>): string {
  const src = md
    .replace(/!\[\[[^\]]*\]\]/g, '')
    .replace(/^\s*\[Instagram (?:reel|post) ↗\]\([^)]*\)\s*$/gm, '')
    .replace(WIKI, (_m, target: string, alias?: string) => {
      const t = target.trim()
      const label = esc((alias ?? t).trim())
      return known.has(t)
        ? `<a class="wikilink" data-node="${esc(t)}">${label}</a>`
        : `<a class="wikilink missing">${label}</a>`
    })
  let html = marked.parse(src, { async: false }) as string
  // The Related paragraph renders as chips; its " · " separators are hidden.
  html = html.replace(/<p><strong>Related<\/strong>([\s\S]*?)<\/p>/, (_m, rest: string) =>
    `<p class="related"><strong>Related</strong>${rest.replace(/ · /g, '<span class="sep"> · </span>')}</p>`)
  return highlight(DOMPurify.sanitize(html, { ADD_ATTR: ['data-node', 'target'] }))
}

// ── Reading aids: section colours, a lead paragraph, and highlighted numbers and caveats ──

const SECTION: Record<string, string> = {
  'how it works': 'how', 'how to use it': 'how', 'why it matters': 'why', 'why it works': 'why',
  'what you need': 'need', 'try it': 'try', 'get it': 'get', 'follow up': 'follow', 'related': 'related',
}
const NUM = /[$€£₹]?\b\d+(?:[.,]\d+)*(?:\s?(?:%|×|x\b|[KMGT]B\b|[kKMB]\b|ms\b|fps\b|p\b|px\b|[GM]?Hz\b|W\b|mAh\b|(?:minute|min|second|sec|hour|hr|day|week|month|year|token|request|star|frame|step)s?\b))?/g
const WARN = /\((?:unverified|unclear|claimed|hype)\)|\bunverified\b|\bnon-commercial\b|\bpaid\b|\bAGPL\b|\bhype\b|\bwon't run\b|\bnot (?:yet )?(?:verified|available|supported)\b/gi
const GOOD = /\bfree(?: tier| and open[- ]source)?\b|\bopen[- ]source\b|\bMIT[- ]licensed\b|\bApache[- ]2\.0\b|\bruns? (?:locally|on your Mac|offline)\b/gi
const TOKEN = new RegExp(`(${WARN.source})|(${GOOD.source})|(${NUM.source})`, 'gi')

function highlight(html: string): string {
  if (typeof document === 'undefined') return html
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  const root = tpl.content

  // Section labels: a paragraph that *starts* with a bold run followed by a line break or nothing.
  root.querySelectorAll('p').forEach((p) => {
    const first = [...p.childNodes].find((n) => n.nodeType !== 3 || n.textContent!.trim())
    if (!(first instanceof HTMLElement) || first.tagName !== 'STRONG') return
    const next = first.nextSibling
    if (next && !(next instanceof HTMLBRElement) && !(next.nodeType === 3 && !next.textContent!.trim())) return
    const key = first.textContent!.trim().toLowerCase().replace(/[:.]$/, '')
    first.classList.add('lbl', `lbl-${SECTION[key] ?? 'other'}`)
  })
  // The opening paragraph is the summary: a touch larger and brighter.
  const lead = root.firstElementChild
  if (lead?.tagName === 'P' && !lead.querySelector('.lbl')) lead.classList.add('lead')

  // Numbers, caveats and "free / open source" in plain text (not inside links, code or labels).
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('a, code, pre, strong') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const texts: Text[] = []
  while (walker.nextNode()) texts.push(walker.currentNode as Text)
  for (const t of texts) {
    const s = t.data
    TOKEN.lastIndex = 0
    if (!TOKEN.test(s)) continue
    TOKEN.lastIndex = 0
    const frag = document.createDocumentFragment()
    let at = 0
    for (let m; (m = TOKEN.exec(s)); ) {
      if (!m[0]) { TOKEN.lastIndex++; continue }
      frag.append(s.slice(at, m.index))
      const span = document.createElement('span')
      span.className = m[1] ? 'hl-warn' : m[2] ? 'hl-good' : 'hl-num'
      span.textContent = m[0]
      frag.append(span)
      at = m.index + m[0].length
    }
    frag.append(s.slice(at))
    t.replaceWith(frag)
  }
  return tpl.innerHTML
}
