import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon, Globe02Icon, InstagramIcon, Note01Icon } from '@hugeicons/core-free-icons'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { GlassButton } from '@/components/liquid-glass'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { api, inObsidian, revealInObsidian } from '@/lib/api'
import { TYPE_INK, duration, plural, relTime, shortDate } from '@/lib/format'
import { renderNote } from '@/lib/markdown'
import type { GraphData, GraphNode, NotePayload } from '@/lib/types'
import { ScoreRing, StateChip, TypeChip } from '@/ui/bits'
import { ReelPlayer } from './ReelPlayer'

export const PANEL_W = 780

interface Props {
  node: GraphNode
  graph: GraphData
  onClose: () => void
  onNavigate: (id: string) => void
  onWatched: (id: string, value: boolean) => void
  onView: (id: string, seconds: number) => void
}

export function NotePanel({ node, graph, onClose, onNavigate, onWatched, onView }: Props) {
  const [note, setNote] = useState<NotePayload | null>(null)
  const [reelIdx, setReelIdx] = useState(0)
  const known = useMemo(() => new Set(graph.nodes.map((n) => n.id)), [graph.nodes])
  const reels = node.reels.map((c) => graph.reels[c]).filter(Boolean)
  const reel = reels[Math.min(reelIdx, reels.length - 1)]
  const color = TYPE_INK[node.type]

  useEffect(() => {
    let live = true
    setNote(null)
    setReelIdx(0)
    api.note(node.id).then((n) => live && setNote(n)).catch(() => {})
    return () => { live = false }
  }, [node.id])

  const html = useMemo(() => (note ? renderNote(note.markdown, known) : ''), [note, known])
  const edges = graph.edges.filter((e) => e.source === node.id || e.target === node.id)

  return (
    <motion.aside
      role="dialog"
      aria-label={node.id}
      initial={{ x: 40, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 40, opacity: 0, transition: { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
      transition={{ type: 'spring', stiffness: 380, damping: 38, mass: 1 }}
      className="absolute top-[76px] right-3 bottom-3 z-30 flex flex-col overflow-hidden rounded-[26px] border border-line bg-surface/[0.92] shadow-[0_40px_120px_-30px_rgba(0,0,0,0.9)] backdrop-blur-2xl"
      style={{ width: `min(${PANEL_W}px, calc(100vw - 24px))` }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      {/* category colour as a hairline of light along the top edge */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${color}, transparent)` }} />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-40 opacity-[0.08]" style={{ background: `radial-gradient(60% 100% at 50% 0%, ${color}, transparent)` }} />

      <header className="relative flex items-start gap-4 px-6 pt-5 pb-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <TypeChip type={node.type} />
            <StateChip state={node.state} />
            {node.generated_by ? <span className="rounded-full border border-line px-2.5 py-0.5 text-caption text-ink-3" title={node.generated_by}>AI-written</span> : null}
          </div>
          <h2 className="mt-3 text-[26px] leading-[1.15] font-semibold tracking-[-0.02em] text-balance text-ink">{node.id}</h2>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-3">
            <span>Added {shortDate(node.added)}</span>
            <span>{node.degree} links</span>
            <span>Opened {node.opens}×</span>
            {node.views ? <span>Watched {node.views}× · {duration(node.watch_seconds)}</span> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-start gap-3">
          <div className="flex flex-col items-center gap-1" title="Try-next score (0–100)">
            <ScoreRing score={node.score} parts={node.score_parts} size={54} stroke={4} />
          </div>
          <GlassButton size="sm" aria-label="Close" className="w-8 !px-0" icon={<HugeiconsIcon icon={Cancel01Icon} />} onClick={onClose} />
        </div>
      </header>

      {/* the toggle the owner asked for: top of the page, off until you say you've watched it */}
      <div className="relative mx-6 mb-4 flex items-center rounded-2xl border border-line bg-white/[0.025] px-4 py-3">
        <Switch label="Watched" checked={node.state === 'watched'} color="#30D158" size="md"
          description={node.state === 'watched' ? `Marked ${relTime(node.watched_at)} · dimmed on the map` : 'Flip it once you have explored this idea'}
          onChange={(v: boolean) => onWatched(node.id, v)} />
      </div>

      <div className="relative flex min-h-0 flex-1 gap-6 px-6 pb-6">
        {reel ? (
          <div className="flex w-[272px] shrink-0 flex-col gap-3">
            <ReelPlayer reel={reel} onView={(s) => onView(node.id, s)} />
            <div className="px-1 text-caption text-ink-3">
              <div className="truncate text-ui text-ink-2" title={reel.title}>{reel.title}</div>
              <div className="mt-0.5">{reel.creator || 'unknown creator'} · {reel.kind === 'post' ? plural(reel.slides?.length || 1, 'slide') : duration(reel.duration_s)} · saved {relTime(reel.saved_at)}</div>
            </div>
            {reels.length > 1 ? (
              <div className="flex gap-1.5 px-1">
                {reels.map((r, i) => (
                  <button key={r.code} onClick={() => setReelIdx(i)} aria-label={`Reel ${i + 1}`}
                    className={`h-1.5 rounded-full transition-all ${i === reelIdx ? 'w-6 bg-ink' : 'w-1.5 bg-white/25 hover:bg-white/45'}`} />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="thin-scroll scroll-fade min-w-0 flex-1 overflow-y-auto pr-1">
          {node.remark ? (
            <aside className="mb-3 rounded-xl border border-accent/20 bg-accent/[0.05] px-3 py-2.5" aria-label="Your remark">
              <div className="text-micro font-semibold tracking-[0.12em] text-accent/80 uppercase">Your remark</div>
              <p className="mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-ink">{node.remark}</p>
              <div className="mt-1 text-micro text-ink-3">Edit it from the node's hover card on the map</div>
            </aside>
          ) : null}
          {note ? (
            <article className="prose-note pt-1" style={{ '--note-accent': color } as React.CSSProperties} onClick={(e) => {
              const a = (e.target as HTMLElement).closest('a.wikilink[data-node]') as HTMLAnchorElement | null
              if (a) { e.preventDefault(); onNavigate(a.dataset.node!) }
              const ext = (e.target as HTMLElement).closest('a[href^="http"]') as HTMLAnchorElement | null
              if (ext) { e.preventDefault(); window.open(ext.href, '_blank', 'noopener') }
            }} dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <div className="flex flex-col gap-3 pt-2">
              {[92, 100, 84, 96, 60].map((w, i) => <div key={i} className="skeleton h-3.5" style={{ width: `${w}%` }} />)}
            </div>
          )}

          {edges.length ? (
            <section className="mt-8 border-t border-line pt-5">
              <div className="label mb-3">Connections</div>
              <ul className="flex flex-col gap-1.5">
                {edges.map((e) => {
                  const out = e.source === node.id
                  const other = out ? e.target : e.source
                  const verb = e.directed ? (out ? e.label : `${e.label} ← `) : e.label
                  return (
                    <li key={other}>
                      <button onClick={() => onNavigate(other)} className="group flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-ui transition-colors hover:bg-white/[0.04]">
                        <span className="w-[104px] shrink-0 font-mono text-micro tracking-wide text-ink-3 uppercase">{e.directed ? (out ? `→ ${e.label}` : `← ${e.label}`) : `↔ ${verb}`}</span>
                        <span className="truncate text-ink-2 group-hover:text-ink">{other}</span>
                        {!e.explicit ? <span className="ml-auto text-micro text-ink-3" title="Inferred from the note types">inferred</span> : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}

          <div className="mt-6 flex flex-wrap gap-2">
            {reel ? (
              <GlassButton size="sm" icon={<HugeiconsIcon icon={InstagramIcon} />} iconPosition="start"
                onClick={() => window.open(reel.url, '_blank', 'noopener')}>Watch on Instagram</GlassButton>
            ) : null}
            {inObsidian ? (
              <GlassButton size="sm" icon={<HugeiconsIcon icon={Globe02Icon} />} iconPosition="start"
                onClick={() => window.open(`${location.origin}/?node=${encodeURIComponent(node.id)}#map`, '_blank', 'noopener')}>Open in browser</GlassButton>
            ) : (
              <GlassButton size="sm" icon={<HugeiconsIcon icon={Note01Icon} />} iconPosition="start" onClick={() => revealInObsidian(node.path)}>Open in Obsidian</GlassButton>
            )}
          </div>
        </div>
      </div>
    </motion.aside>
  )
}
