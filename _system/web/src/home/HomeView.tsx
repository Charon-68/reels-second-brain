import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, ArrowUpRight01Icon, CheckmarkCircle02Icon, InformationCircleIcon } from '@hugeicons/core-free-icons'
import NumberFlow from '@number-flow/react'
import { motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import { media } from '@/lib/api'
import { ACCENT, TYPE_INK, TYPE_LABEL, greeting, plural, relTime } from '@/lib/format'
import type { Flag, FlagAction, HomeData, NodeType, QueueRow, Stage } from '@/lib/types'
import { TypeDot } from '@/ui/bits'

export type ActionTarget = { code?: string; url?: string; id?: string; flagId?: string }

const TABS: { value: Stage; label: string; empty: string }[] = [
  { value: 'live', label: 'Live', empty: 'Nothing is processing. Save a Reel or post in Brave and it appears here within seconds.' },
  { value: 'waiting', label: 'Waiting', empty: 'No Reel is waiting for the AI pass.' },
  { value: 'review', label: 'Review', empty: 'Nothing to review. AI-written notes land here first.' },
  { value: 'done', label: 'Done', empty: 'No processed Reels yet.' },
  { value: 'failed', label: 'Failed', empty: 'No failures.' },
  { value: 'removed', label: 'Removed', empty: 'Nothing removed.' },
]
const PIPE = ['download', 'transcribe', 'frames', 'ocr', 'preview', 'understand', 'verify', 'write', 'link']
const PIPE_LABEL: Record<string, string> = { download: 'Download', transcribe: 'Transcribe', frames: 'Frames', ocr: 'OCR', preview: 'Preview', understand: 'Watch', verify: 'Verify', write: 'Write', link: 'Link' }
const fade = (i: number) => ({ initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.04 * i, duration: 0.35, ease: [0.23, 1, 0.32, 1] as const } })

interface Props {
  home: HomeData | null
  onOpenNode: (id: string) => void
  onAction: (a: FlagAction | { action: string }, target?: ActionTarget) => Promise<void> | void
  onSettings: () => void
}

export function HomeView({ home, onOpenNode, onAction, onSettings }: Props) {
  // null = follow the queue: show the first stage that has something in it
  const [picked, setTab] = useState<Stage | null>(null)
  const counts = useMemo(() => {
    const c: Record<Stage, number> = { live: 0, waiting: 0, review: 0, done: 0, failed: 0, removed: 0 }
    home?.queue.forEach((r) => { c[r.stage] = (c[r.stage] ?? 0) + 1 })
    return c
  }, [home])
  const tab: Stage = picked ?? ((['live', 'waiting', 'review', 'failed', 'done'] as Stage[]).find((t) => counts[t]) ?? 'live')
  const rows = home?.queue.filter((r) => r.stage === tab) ?? []
  const s = home?.stats

  if (!home || !s) {
    return <div className="grid h-full place-items-center text-ink-3"><div className="skeleton h-4 w-40" /></div>
  }
  const today = home.queue.filter((r) => r.saved_at && Date.now() - new Date(r.saved_at).getTime() < 86400000).length
  const forBrave = home.queue.filter((r) => r.worker === 'awaiting_media').length
  const running = counts.live - forBrave

  return (
    <div className="thin-scroll h-full overflow-y-auto">
      <div className="mx-auto max-w-[1180px] px-8 pt-28 pb-24">
        <motion.header {...fade(0)} className="flex flex-wrap items-end justify-between gap-8">
          <div>
            <h1 className="font-serif text-[52px] leading-none tracking-[-0.01em] text-ink italic">{greeting()}.</h1>
            <p className="mt-3 max-w-[520px] text-[15px] text-ink-2">
              {running > 0 ? `${plural(running, 'save')} processing right now. ` : ''}
              {forBrave ? `${plural(forBrave, 'save')} waiting for Brave to read ${forBrave === 1 ? 'it' : 'them'}. ` : ''}
              {today ? `${plural(today, 'save')} in the last day. ` : ''}
              {s.nodes - s.opened > 0 ? `${s.nodes - s.opened} ideas on your map you haven't opened yet.` : 'You have opened every idea on the map.'}
            </p>
          </div>
          <dl className="flex gap-10">
            {[
              ['Ideas', s.nodes],
              ['Links', s.edges],
              ['Explored', Math.round(s.explored * 100), '%'],
              ['Watched', s.watched],
            ].map(([k, v, suf]) => (
              <div key={k as string}>
                <dt className="label">{k}</dt>
                <dd className="mt-1 text-[34px] leading-none font-semibold tracking-[-0.03em] text-ink">
                  <NumberFlow value={v as number} suffix={(suf as string) ?? ''} className="tnum" />
                </dd>
              </div>
            ))}
          </dl>
        </motion.header>

        <div className="mt-12 grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          {/* ---------------- pipeline */}
          <motion.section {...fade(1)} className="bevel flex min-h-[460px] flex-col p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[15px] font-semibold text-ink">Pipeline</h2>
                <p className="text-caption text-ink-3">Every saved Reel and post, from download to a node on the map.</p>
              </div>
              <GlassTabs aria-label="Queue" size="sm" value={tab} onValueChange={setTab}
                options={TABS.map((t) => ({ value: t.value, label: <span className="flex items-center gap-1.5">{t.label}{counts[t.value] ? <span className="tnum font-mono text-[10.5px] opacity-60">{counts[t.value]}</span> : null}</span> }))} />
            </div>
            <div className="mt-4 flex flex-1 flex-col">
              {rows.length === 0 ? (
                <div className="px-8 py-20 text-center text-ui text-ink-3">{TABS.find((t) => t.value === tab)!.empty}</div>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {rows.slice(0, 60).map((r, i) => <QueueItem key={r.code} r={r} i={i} onAction={onAction} />)}
                </ul>
              )}
            </div>
          </motion.section>

          <div className="flex flex-col gap-5">
            {/* ---------------- flags */}
            <motion.section {...fade(2)} className="bevel p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold text-ink">Needs attention</h2>
                <span className="tnum font-mono text-caption text-ink-3">{home.flags.length}</span>
              </div>
              {home.flags.length === 0 ? (
                <p className="mt-6 flex items-center gap-2 text-ui text-ink-3"><HugeiconsIcon icon={CheckmarkCircle02Icon} size={16} color="#30D158" /> All clear.</p>
              ) : (
                <ul className="mt-4 flex flex-col gap-2.5">
                  {home.flags.slice(0, 8).map((f) => <FlagItem key={f.id} f={f} onAction={onAction} onSettings={onSettings} />)}
                </ul>
              )}
            </motion.section>

            {/* ---------------- next up */}
            <motion.section {...fade(3)} className="bevel p-5">
              <h2 className="text-[15px] font-semibold text-ink">Try next</h2>
              <p className="text-caption text-ink-3">Highest try scores you haven't marked watched.</p>
              <ol className="mt-3 flex flex-col">
                {s.next_up.map((n, i) => (
                  <li key={n.id}>
                    <button onClick={() => onOpenNode(n.id)} className="group flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-white/[0.04]">
                      <span className="tnum w-4 font-mono text-caption text-ink-3">{i + 1}</span>
                      <TypeDot type={n.type} />
                      <span className="min-w-0 flex-1 truncate text-ui text-ink-2 group-hover:text-ink">{n.id}</span>
                      <span className="tnum font-mono text-ui text-ink">{n.score}</span>
                      <HugeiconsIcon icon={ArrowRight01Icon} size={14} className="text-ink-3 opacity-0 transition-opacity group-hover:opacity-100" />
                    </button>
                  </li>
                ))}
              </ol>
            </motion.section>

            {/* ---------------- discovery */}
            <motion.section {...fade(4)} className="bevel p-5">
              <h2 className="text-[15px] font-semibold text-ink">Discovery</h2>
              <p className="text-caption text-ink-3">How much of each kind of idea you have opened, and watched.</p>
              <div className="mt-4 flex flex-col gap-3.5">
                {(Object.keys(TYPE_INK) as NodeType[]).map((t) => {
                  const b = s.by_type[t] ?? { total: 0, opened: 0, watched: 0 }
                  const tot = b.total || 1
                  return (
                    <div key={t}>
                      <div className="mb-1.5 flex justify-between text-caption">
                        <span className="flex items-center gap-2 text-ink-2"><TypeDot type={t} size={6} />{TYPE_LABEL[t]}s</span>
                        <span className="tnum font-mono text-ink-3">{b.opened}/{b.total} · {b.watched} watched</span>
                      </div>
                      <div className="relative h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                        <div className="absolute inset-y-0 left-0 rounded-full opacity-35" style={{ width: `${(b.opened / tot) * 100}%`, background: TYPE_INK[t] }} />
                        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(b.watched / tot) * 100}%`, background: TYPE_INK[t] }} />
                      </div>
                    </div>
                  )
                })}
              </div>
              {s.recent.length ? (
                <div className="mt-5 border-t border-line pt-4">
                  <div className="label mb-2">Recently opened</div>
                  <div className="flex flex-wrap gap-1.5">
                    {s.recent.map((r) => (
                      <button key={r.id} onClick={() => onOpenNode(r.id)} className="flex h-7 items-center gap-1.5 rounded-full border border-line px-2.5 text-caption text-ink-2 transition-colors hover:border-line-strong hover:text-ink">
                        <TypeDot type={r.type} size={5} />{r.id}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </motion.section>
          </div>
        </div>
      </div>
    </div>
  )
}

function QueueItem({ r, i, onAction }: { r: QueueRow; i: number; onAction: Props['onAction'] }) {
  const step = r.ai === 'running' ? r.ai_step : r.step
  const idx = step ? PIPE.indexOf(step) : r.worker === 'queued' ? -1 : -1
  return (
    <motion.li {...fade(Math.min(i, 8))} className="flex items-center gap-4 py-3">
      <div className="relative h-[58px] w-[34px] shrink-0 overflow-hidden rounded-lg bg-surface-3">
        {r.poster ? <img src={media(r.poster)} alt="" className="h-full w-full object-cover" loading="lazy" /> : null}
        {r.stage === 'live' && r.worker !== 'awaiting_media' ? <div className="absolute inset-0 grid place-items-center bg-black/40"><span className="size-4 rounded-full border-2 border-white/30 border-t-white" style={{ animation: 'spin .8s linear infinite' }} /></div> : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui font-medium text-ink">{r.title && !/^(Reel|Post) /.test(r.title) ? r.title : r.code}</div>
        <div className="mt-0.5 truncate text-caption text-ink-3">
          {[r.kind === 'post' ? 'Post' : null, r.creator, r.saved_at ? `saved ${relTime(r.saved_at)}` : r.queued_at ? `queued ${relTime(r.queued_at)}` : null, r.priority ? `priority ${r.priority}` : null, r.generated_by ? 'AI-written' : null].filter(Boolean).join(' · ')}
        </div>
        {r.worker === 'awaiting_media' ? (
          <div className="mt-1.5 text-caption text-ink-2">
            {r.step_label}<span className="text-ink-3"> · opens in a background tab while Brave is running</span>
          </div>
        ) : r.stage === 'live' ? (
          <div className="mt-2 flex items-center gap-1" aria-label={`Step: ${r.step_label}`}>
            {PIPE.map((p, k) => (
              <div key={p} className="flex flex-col gap-1" title={PIPE_LABEL[p]}>
                <div className="h-1 w-7 rounded-full" style={{ background: k < idx ? 'rgba(237,238,240,.55)' : k === idx ? ACCENT : 'rgba(255,255,255,.08)', boxShadow: k === idx ? `0 0 8px ${ACCENT}` : undefined, animation: k === idx ? 'breathe 1.4s ease-in-out infinite' : undefined }} />
              </div>
            ))}
            <span className="ml-2 text-caption text-ink-2">{r.step_label || 'Queued'}</span>
          </div>
        ) : null}
        {r.stage === 'failed' && r.error ? <div className="mt-1 line-clamp-1 text-caption text-[#ff8a80]" title={r.error}>{r.error.replace(/^.*?ERROR: \[Instagram\] [^:]+: /, '')}</div> : null}
        {r.ai_error && r.stage === 'waiting' ? <div className="mt-1 line-clamp-1 text-caption text-[#F2B661]" title={r.ai_error}>AI pass failed: {r.ai_error}</div> : null}
      </div>
      <div className="flex shrink-0 gap-2">
        {r.stage === 'failed' ? <GlassButton size="sm" onClick={() => onAction({ action: 'retry' }, r)}>Retry</GlassButton> : null}
        {r.stage !== 'removed' && (r.stage === 'failed' || r.stage === 'live' || r.stage === 'waiting') && r.worker !== 'processing' && r.ai !== 'running' ? (
          <GlassButton size="sm" aria-label={`Remove ${r.code}`} title="Remove it, its ideas on the map, and unsave it on Instagram"
            className="text-[#FF8A80]" onClick={() => onAction({ action: 'remove_reel' }, r)}>Remove</GlassButton>
        ) : null}
        {r.stage === 'waiting' ? <GlassButton size="sm" material="tinted" className="bg-[#D7FF5E] text-black" onClick={() => onAction({ action: 'process' }, r)}>Process</GlassButton> : null}
        {r.stage === 'review' ? <GlassButton size="sm" onClick={() => onAction({ action: 'reviewed' }, r)}>Mark reviewed</GlassButton> : null}
        {r.url ? (
          <GlassButton size="sm" asChild aria-label="Open on Instagram" className="w-8 !px-0">
            <a href={r.url} target="_blank" rel="noreferrer"><HugeiconsIcon icon={ArrowUpRight01Icon} /></a>
          </GlassButton>
        ) : null}
      </div>
    </motion.li>
  )
}

function FlagItem({ f, onAction, onSettings }: { f: Flag; onAction: Props['onAction']; onSettings: () => void }) {
  const tone = f.level === 'error' ? '#FF6B6B' : f.level === 'warn' ? '#F2B661' : '#8AA9FF'
  const [busy, setBusy] = useState<string | null>(null)
  return (
    <li className="rounded-2xl border border-line bg-white/[0.02] p-3.5">
      <div className="flex gap-2.5">
        <HugeiconsIcon icon={f.level === 'info' ? InformationCircleIcon : Alert02Icon} size={16} color={tone} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-ui font-medium text-ink">{f.title}</div>
          <p className="mt-0.5 text-caption leading-relaxed text-ink-2">{f.detail}</p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {f.actions.map((a, k) => (
              <button key={a.action} disabled={!!busy}
                onClick={async () => {
                  if (a.action === 'settings') return onSettings()
                  setBusy(a.action)
                  try { await onAction(a, { ...(f.target ?? {}), flagId: f.id }) } finally { setBusy(null) }
                }}
                className={`h-7 rounded-full px-3 text-caption font-medium transition-colors disabled:opacity-50 ${k === 0 ? 'bg-ink text-canvas hover:bg-white' : 'border border-line-strong text-ink-2 hover:text-ink'}`}>
                {busy === a.action ? '…' : a.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </li>
  )
}
