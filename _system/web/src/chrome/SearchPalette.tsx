import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { TYPE_LABEL } from '@/lib/format'
import type { GraphData, GraphNode } from '@/lib/types'
import { Kbd, TypeDot } from '@/ui/bits'

/** ⌘K: jump to any idea by name or by what it says. */
export function SearchPalette({ open, graph, onClose, onPick }: { open: boolean; graph: GraphData | null; onClose: () => void; onPick: (n: GraphNode) => void }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) { setQ(""); setI(0) } }, [open])
  const results = useMemo(() => {
    if (!graph) return []
    const s = q.trim().toLowerCase()
    if (!s) return [...graph.nodes].sort((a, b) => b.score - a.score).slice(0, 8)
    return graph.nodes
      .map((n) => {
        const name = n.id.toLowerCase()
        const score = name.startsWith(s) ? 3 : name.includes(s) ? 2 : n.excerpt.toLowerCase().includes(s) ? 1 : 0
        return { n, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.n.score - a.n.score)
      .slice(0, 9)
      .map((x) => x.n)
  }, [q, graph])

  return (
    <AnimatePresence>
      {open ? (
        <motion.div className="fixed inset-0 z-[70] flex justify-center bg-black/40 pt-[14vh] backdrop-blur-md"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}
          onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.div role="dialog" aria-label="Search ideas" className="h-fit w-[560px] max-w-[calc(100vw-32px)] overflow-hidden rounded-[22px] border border-line-strong bg-surface/95 shadow-[0_40px_120px_-20px_rgba(0,0,0,.9)]"
            initial={{ scale: 0.96, y: -8 }} animate={{ scale: 1, y: 0 }} exit={{ scale: 0.98, opacity: 0 }} transition={{ type: 'spring', stiffness: 520, damping: 34 }}>
            <input ref={input} autoFocus value={q} onChange={(e) => { setQ(e.target.value); setI(0) }} placeholder="Search ideas, tools, techniques…"
              className="h-14 w-full border-b border-line bg-transparent px-5 text-[16px] text-ink outline-none placeholder:text-ink-3"
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose()
                if (e.key === 'ArrowDown') { e.preventDefault(); setI((v) => Math.min(v + 1, results.length - 1)) }
                if (e.key === 'ArrowUp') { e.preventDefault(); setI((v) => Math.max(v - 1, 0)) }
                if (e.key === 'Enter' && results[i]) onPick(results[i])
              }} />
            <ul className="max-h-[52vh] overflow-y-auto p-2" role="listbox">
              {results.map((n, k) => (
                <li key={n.id} role="option" aria-selected={k === i}>
                  <button onMouseEnter={() => setI(k)} onClick={() => onPick(n)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ${k === i ? 'bg-white/[0.06]' : ''}`}>
                    <TypeDot type={n.type} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui font-medium text-ink">{n.id}</div>
                      <div className="truncate text-caption text-ink-3">{TYPE_LABEL[n.type]} · {n.excerpt}</div>
                    </div>
                    <span className="tnum font-mono text-caption text-ink-2">{n.score}</span>
                  </button>
                </li>
              ))}
              {!results.length ? <li className="px-3 py-6 text-center text-ui text-ink-3">No idea matches “{q}”.</li> : null}
            </ul>
            <div className="flex gap-4 border-t border-line px-5 py-2.5 text-micro text-ink-3">
              <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> move</span><span><Kbd>↵</Kbd> open</span><span><Kbd>esc</Kbd> close</span>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
