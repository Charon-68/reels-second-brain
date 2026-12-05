import NumberFlow from '@number-flow/react'
import type { ReactNode } from 'react'
import { ACCENT, NEW_RING, TYPE_INK, TYPE_LABEL } from '@/lib/format'
import type { GraphNode, NodeType, ScoreParts } from '@/lib/types'

export function TypeDot({ type, size = 8 }: { type: NodeType; size?: number }) {
  return <span aria-hidden className="inline-block shrink-0 rounded-full" style={{ width: size, height: size, background: TYPE_INK[type], boxShadow: `0 0 10px ${TYPE_INK[type]}66` }} />
}

export function TypeChip({ type }: { type: NodeType }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-line px-2.5 text-caption font-medium text-ink-2">
      <TypeDot type={type} size={6} />
      {TYPE_LABEL[type]}
    </span>
  )
}

export function StateChip({ state }: { state: GraphNode['state'] }) {
  const map = {
    new: { label: 'Not opened', color: NEW_RING },
    opened: { label: 'Opened', color: '#9BA1AD' },
    watched: { label: 'Watched', color: '#30D158' },
  } as const
  const s = map[state]
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-line px-2.5 text-caption font-medium text-ink-2">
      <span className="size-1.5 rounded-full" style={{ background: s.color, boxShadow: state === 'new' ? `0 0 8px ${s.color}` : undefined }} />
      {s.label}
    </span>
  )
}

/** The 0–100 "try next" score as a ring; the arc is split by what built it. */
export function ScoreRing({ score, parts, size = 64, stroke = 5 }: { score: number; parts?: ScoreParts; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const frac = Math.max(0, Math.min(score, 100)) / 100
  return (
    <div className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={ACCENT} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={`${c * frac} ${c}`} style={{ transition: 'stroke-dasharray .6s var(--ease-out-expo)', filter: `drop-shadow(0 0 6px ${ACCENT}55)` }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <NumberFlow value={score} className="tnum font-semibold tracking-tight" style={{ fontSize: size * 0.32 }} />
      </div>
      {parts ? <span className="sr-only">Score {score} of 100</span> : null}
    </div>
  )
}

const PART_LABEL: Record<keyof ScoreParts, { label: string; hint: string; weight: string }> = {
  value: { label: 'Value', hint: 'How useful the idea is (assessed when written)', weight: '35%' },
  hype: { label: 'Hype', hint: 'GitHub stars, Hacker News buzz and assessed market attention', weight: '20%' },
  interest: { label: 'Your interest', hint: 'Similarity to what you open and watch', weight: '25%' },
  connectivity: { label: 'Centrality', hint: 'How densely it links into the map (PageRank)', weight: '20%' },
}

export function ScoreBars({ parts }: { parts: ScoreParts }) {
  return (
    <div className="flex flex-col gap-2.5">
      {(Object.keys(PART_LABEL) as (keyof ScoreParts)[]).map((k) => (
        <div key={k} title={PART_LABEL[k].hint}>
          <div className="mb-1 flex items-baseline justify-between text-caption">
            <span className="text-ink-2">{PART_LABEL[k].label} <span className="text-ink-3">· {PART_LABEL[k].weight}</span></span>
            <span className="tnum font-mono text-ink-2">{Math.round(parts[k] * 100)}</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-white/6">
            <div className="h-full rounded-full bg-ink/70" style={{ width: `${Math.round(parts[k] * 100)}%`, transition: 'width .6s var(--ease-out-expo)' }} />
          </div>
        </div>
      ))}
    </div>
  )
}

export function Stat({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <div className="label">{label}</div>
      <div className="mt-1 text-[15px] font-medium text-ink">{children}</div>
      {hint ? <div className="text-caption text-ink-3">{hint}</div> : null}
    </div>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border border-line-strong bg-white/4 px-1.5 py-0.5 font-mono text-micro text-ink-2">{children}</kbd>
}
