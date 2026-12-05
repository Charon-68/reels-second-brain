import { motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { GlassTabs } from '@/components/liquid-glass'
import { TYPE_LABEL, relTime, shortDate } from '@/lib/format'
import type { GraphData, GraphNode, NodeState, NodeType } from '@/lib/types'
import { StateChip, TypeDot } from '@/ui/bits'

type Sort = 'score' | 'added' | 'opened' | 'links' | 'name'
const COLS: { key: Sort; label: string; cls: string }[] = [
  { key: 'name', label: 'Idea', cls: 'flex-1 min-w-0' },
  { key: 'score', label: 'Score', cls: 'w-16 text-right' },
  { key: 'links', label: 'Links', cls: 'w-14 text-right' },
  { key: 'opened', label: 'Opened', cls: 'w-24 text-right' },
  { key: 'added', label: 'Added', cls: 'w-28 text-right' },
]

/** Every idea as a sortable list: the keyboard- and screen-reader-friendly way into the map. */
export function LibraryView({ graph, onOpen }: { graph: GraphData | null; onOpen: (n: GraphNode) => void }) {
  const [type, setType] = useState<'all' | NodeType>('all')
  const [state, setState] = useState<'all' | NodeState>('all')
  const [sort, setSort] = useState<Sort>('score')
  const rows = useMemo(() => {
    if (!graph) return []
    const r = graph.nodes.filter((n) => (type === 'all' || n.type === type) && (state === 'all' || n.state === state))
    const by: Record<Sort, (a: GraphNode, b: GraphNode) => number> = {
      score: (a, b) => b.score - a.score,
      added: (a, b) => b.added.localeCompare(a.added),
      opened: (a, b) => (b.last_opened ?? '').localeCompare(a.last_opened ?? ''),
      links: (a, b) => b.degree - a.degree,
      name: (a, b) => a.id.localeCompare(b.id),
    }
    return r.sort(by[sort])
  }, [graph, type, state, sort])

  return (
    <div className="thin-scroll h-full overflow-y-auto">
      <div className="mx-auto max-w-[980px] px-8 pt-28 pb-24">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-serif text-[44px] leading-none text-ink italic">Library</h1>
            <p className="mt-2 text-ui text-ink-3">{rows.length} of {graph?.nodes.length ?? 0} ideas</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <GlassTabs aria-label="Type" size="sm" value={type} onValueChange={setType}
              options={[{ value: 'all', label: 'All' }, ...(['concept', 'tool', 'technique', 'idea'] as NodeType[]).map((t) => ({ value: t, label: `${TYPE_LABEL[t]}s` }))]} />
            <GlassTabs aria-label="State" size="sm" value={state} onValueChange={setState}
              options={[{ value: 'all', label: 'Any' }, { value: 'new', label: 'New' }, { value: 'opened', label: 'Opened' }, { value: 'watched', label: 'Watched' }]} />
          </div>
        </div>
        <div className="bevel mt-8 overflow-hidden">
          <div className="flex items-center gap-4 border-b border-line px-5 py-3">
            {COLS.map((c) => (
              <button key={c.key} onClick={() => setSort(c.key)} className={`label ${c.cls} transition-colors ${sort === c.key ? '!text-ink' : 'hover:text-ink-2'}`}>
                {c.label}{sort === c.key ? ' ↓' : ''}
              </button>
            ))}
          </div>
          <ul>
            {rows.map((n, i) => (
              <motion.li key={n.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 20) * 0.015 }}>
                <button onClick={() => onOpen(n)} className="group flex w-full items-center gap-4 border-b border-line/60 px-5 py-3 text-left transition-colors last:border-0 hover:bg-white/[0.03]">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <TypeDot type={n.type} />
                    <div className="min-w-0">
                      <div className={`truncate text-ui font-medium ${n.state === 'watched' ? 'text-ink-3' : 'text-ink'}`}>{n.id}</div>
                      <div className="truncate text-caption text-ink-3">{n.excerpt}</div>
                    </div>
                    <span className="ml-auto hidden shrink-0 md:block"><StateChip state={n.state} /></span>
                  </div>
                  <span className="tnum w-16 text-right font-mono text-ui text-ink">{n.score}</span>
                  <span className="tnum w-14 text-right font-mono text-ui text-ink-2">{n.degree}</span>
                  <span className="w-24 text-right text-caption text-ink-2">{n.opens ? relTime(n.last_opened) : '—'}</span>
                  <span className="w-28 text-right text-caption text-ink-3">{shortDate(n.added)}</span>
                </button>
              </motion.li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
