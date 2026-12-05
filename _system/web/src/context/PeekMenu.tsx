import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, CheckmarkCircle02Icon, Delete02Icon, Note01Icon, ViewIcon } from '@hugeicons/core-free-icons'
import { motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator, GlassCard } from '@/components/liquid-glass'
import { media } from '@/lib/api'
import { TYPE_INK, duration, relTime, shortDate } from '@/lib/format'
import type { GraphData, GraphNode } from '@/lib/types'
import { ScoreBars, ScoreRing, StateChip, TypeChip } from '@/ui/bits'

interface Props {
  node: GraphNode
  graph: GraphData
  at: { x: number; y: number }
  onClose: () => void
  onOpen: () => void
  onWatched: (v: boolean) => void
  onReveal: () => void
  onRemove: () => void
}

const SPRING = { type: 'spring', stiffness: 600, damping: 30, mass: 0.8 } as const
const CARD_W = 344

/** Haptic Touch for a node: the map blurs, a preview springs out of the node, the actions sit under it. */
export function PeekMenu({ node, graph, at, onClose, onOpen, onWatched, onReveal, onRemove }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: at.x - CARD_W / 2, top: at.y + 24, origin: 'top center' })
  const reel = node.reel ? graph.reels[node.reel] : null
  const color = TYPE_INK[node.type]
  const linkCount = node.degree
  const interestPct = Math.round(node.score_parts.interest * 100)

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const h = el.offsetHeight
    const vw = window.innerWidth
    const vh = window.innerHeight
    let top = at.y + 26
    let origin = 'top center'
    if (top + h > vh - 16) {
      top = at.y - h - 26
      origin = 'bottom center'
    }
    if (top < 16) top = Math.max(16, (vh - h) / 2)
    const left = Math.min(Math.max(at.x - CARD_W / 2, 16), vw - CARD_W - 16)
    setPos({ left, top, origin })
  }, [at.x, at.y])

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <motion.div aria-hidden className="absolute inset-0 bg-black/35 backdrop-blur-[18px]"
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
        onPointerDown={onClose} />
      {/* the pressed node, lifted above the blur */}
      <motion.div aria-hidden className="pointer-events-none absolute rounded-full"
        style={{ left: at.x - 9, top: at.y - 9, width: 18, height: 18, background: color, boxShadow: `0 0 0 6px ${color}22, 0 0 30px ${color}88` }}
        initial={{ scale: 0.6 }} animate={{ scale: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={SPRING} />

      <motion.div ref={box} role="menu" aria-label={`${node.id} actions`}
        className="absolute flex flex-col gap-2.5"
        style={{ left: pos.left, top: pos.top, width: CARD_W, transformOrigin: pos.origin }}
        initial={{ opacity: 0, scale: 0.9, y: pos.origin.startsWith('top') ? -8 : 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.14 } }}
        transition={SPRING}>
        <GlassCard className="overflow-hidden !rounded-[24px] p-0">
          <div className="flex gap-3.5 p-4">
            {reel?.poster ? (
              <img src={media(reel.poster)} alt="" className="h-[92px] w-[52px] shrink-0 rounded-xl object-cover" />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap gap-1.5"><TypeChip type={node.type} /><StateChip state={node.state} /></div>
              <div className="mt-2 font-serif text-[24px] leading-[1.05] text-balance text-white italic">{node.id}</div>
              <p className="mt-1.5 line-clamp-2 text-caption text-white/60">{node.excerpt}</p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-px border-t border-white/10 bg-white/10 text-center">
            {[
              ['Added', shortDate(node.added)],
              ['Opened', `${node.opens}×`],
              ['Watched', node.views ? `${node.views}× · ${duration(node.watch_seconds)}` : '—'],
            ].map(([k, v]) => (
              <div key={k} className="bg-black/20 px-2 py-2.5">
                <div className="text-micro tracking-wide text-white/45 uppercase">{k}</div>
                <div className="tnum mt-0.5 font-mono text-caption text-white/90">{v}</div>
              </div>
            ))}
          </div>

          <div className="flex gap-4 border-t border-white/10 p-4">
            <div className="flex flex-col items-center gap-1.5">
              <ScoreRing score={node.score} parts={node.score_parts} size={68} />
              <span className="text-micro tracking-wide text-white/45 uppercase">Try score</span>
            </div>
            <div className="min-w-0 flex-1"><ScoreBars parts={node.score_parts} /></div>
          </div>

          <div className="border-t border-white/10 px-4 pt-3 pb-4 text-caption text-white/70">
            <div className="flex justify-between">
              <span>Match with your interests</span>
              <span className="tnum font-mono text-white">{interestPct}%</span>
            </div>
            <div className="mt-1 flex justify-between">
              <span>Links into the map</span>
              <span className="tnum font-mono text-white">{linkCount}</span>
            </div>
            {node.hype_sources.stars ? (
              <div className="mt-1 flex justify-between"><span>GitHub ★ {node.hype_sources.repo}</span><span className="tnum font-mono text-white">{node.hype_sources.stars.toLocaleString()}</span></div>
            ) : null}
            {node.hype_sources.hn_points ? (
              <div className="mt-1 flex justify-between"><span>Hacker News, last 12 months</span><span className="tnum font-mono text-white">{node.hype_sources.hn_points.toLocaleString()} pts</span></div>
            ) : null}
            {node.last_opened ? <div className="mt-1 flex justify-between"><span>Last opened</span><span className="text-white">{relTime(node.last_opened)}</span></div> : null}
            {node.similar.length ? (
              <div className="mt-3">
                <div className="mb-1.5 text-micro tracking-wide text-white/45 uppercase">Most similar</div>
                <div className="flex flex-col gap-1">
                  {node.similar.slice(0, 3).map((s) => (
                    <div key={s.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-white/85">{s.id}</span>
                      <span className="h-1 w-14 overflow-hidden rounded-full bg-white/10"><span className="block h-full rounded-full bg-white/70" style={{ width: `${Math.min(s.score * 220, 100)}%` }} /></span>
                      <span className="tnum w-9 text-right font-mono text-white/60">{s.score.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </GlassCard>

        <GlassButtonGroup orientation="vertical" material="clear" tint={0.55} aria-label="Node actions" className="w-full text-ink">
          <GlassButtonGroupItem className="justify-start gap-3" onClick={onOpen}>
            <HugeiconsIcon icon={ViewIcon} /> Open note and Reel
          </GlassButtonGroupItem>
          <GlassButtonGroupItem className="justify-start gap-3" onClick={() => onWatched(node.state !== 'watched')}>
            <HugeiconsIcon icon={CheckmarkCircle02Icon} /> {node.state === 'watched' ? 'Mark as not watched' : 'Mark as watched'}
          </GlassButtonGroupItem>
          {reel ? (
            <GlassButtonGroupItem className="justify-start gap-3" onClick={() => window.open(reel.url, '_blank', 'noopener')}>
              <HugeiconsIcon icon={ArrowUpRight01Icon} /> Watch on Instagram
            </GlassButtonGroupItem>
          ) : null}
          <GlassButtonGroupItem className="justify-start gap-3" onClick={onReveal}>
            <HugeiconsIcon icon={Note01Icon} /> Reveal in Obsidian
          </GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem className="justify-start gap-3 !text-[#ff453a]" onClick={onRemove}>
            <HugeiconsIcon icon={Delete02Icon} /> Remove from map
          </GlassButtonGroupItem>
        </GlassButtonGroup>
      </motion.div>
    </div>
  )
}
