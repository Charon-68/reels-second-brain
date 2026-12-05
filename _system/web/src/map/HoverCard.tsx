import NumberFlow from '@number-flow/react'
import { HugeiconsIcon } from '@hugeicons/react'
import { NoteEditIcon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import { forwardRef, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { TYPE_INK, TYPE_LABEL } from '@/lib/format'
import type { GraphNode } from '@/lib/types'

/** Height the floating score takes above the card (ring + gap); the map's placement and the
 *  connector line both need it. */
export const HALO = 52
export const HALO_GAP = 10

type Mode = 'info' | 'remark' | 'edit'

interface Props {
  node: GraphNode
  style: React.CSSProperties
  onOpen: () => void
  /** the pointer is on the card / a remark is being edited: the map keeps the card meanwhile */
  onInside: (inside: boolean) => void
  onEditing: (editing: boolean) => void
  onWheel: (e: React.WheelEvent) => void
  onSaveRemark: (text: string) => Promise<boolean>
}

const EASE = [0.23, 1, 0.32, 1] as const
const swap = {
  initial: { opacity: 0, y: 6, filter: 'blur(3px)' },
  animate: { opacity: 1, y: 0, filter: 'blur(0px)' },
  exit: { opacity: 0, y: -6, filter: 'blur(3px)' },
  transition: { duration: 0.2, ease: EASE },
}

/** The card shown while resting on a node: what it is, a short description and the owner's remark.
 *  Its score floats above it as a ring that fills to the score. Resting on "Remark" swaps the body to
 *  the remark; clicking it edits the remark in place (⌘↵ saves, Esc cancels). */
export const HoverCard = forwardRef<HTMLDivElement, Props>(function HoverCard({ node, style, onOpen, onInside, onEditing, onWheel, onSaveRemark }, ref) {
  const [mode, setMode] = useState<Mode>('info')
  const [draft, setDraft] = useState(node.remark ?? '')
  const [saving, setSaving] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const infoH = useRef(0)
  const leaveT = useRef(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const ink = TYPE_INK[node.type]
  const remark = node.remark?.trim() || ''

  // the remark and editor take the same box as the description, so the card never jumps
  useLayoutEffect(() => {
    if (mode === 'info' && body.current) infoH.current = body.current.offsetHeight
  }, [mode, node.id])
  useEffect(() => () => { window.clearTimeout(leaveT.current); onEditing(false); onInside(false) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    onEditing(mode === 'edit')
    if (mode === 'edit') window.setTimeout(() => { if (document.activeElement !== area.current) area.current?.focus() }, 30)
  }, [mode]) // eslint-disable-line react-hooks/exhaustive-deps

  const showRemark = () => { window.clearTimeout(leaveT.current); if (mode === 'info') setMode('remark') }
  // back to the description a beat after the pointer leaves the remark (not when it moves onto it)
  const hideRemark = () => { window.clearTimeout(leaveT.current); leaveT.current = window.setTimeout(() => setMode((m) => (m === 'remark' ? 'info' : m)), 220) }

  const save = async () => {
    if (saving) return
    if (draft.trim() === remark) { setMode(remark ? 'remark' : 'info'); return } // nothing changed
    setSaving(true)
    const ok = await onSaveRemark(draft)
    setSaving(false)
    if (ok) setMode(draft.trim() ? 'remark' : 'info')
  }
  const cancel = () => { setDraft(remark); setMode(remark ? 'remark' : 'info') }

  const lockH = mode !== 'info' && infoH.current ? Math.max(infoH.current, mode === 'edit' ? 128 : 0) : undefined

  return (
    <motion.div ref={ref} className="absolute z-20 flex w-[284px] flex-col items-center"
      style={style}
      initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.16 }}
      onPointerEnter={() => onInside(true)} onPointerLeave={() => onInside(false)}
      onWheel={(e) => { if (mode === 'info') onWheel(e) }}>
      <ScoreHalo score={node.score} />

      <div className="w-full rounded-2xl border border-line bg-surface/90 px-3.5 py-3 shadow-2xl backdrop-blur-xl"
        style={{ marginTop: HALO_GAP, cursor: mode === 'edit' ? 'auto' : 'pointer' }}
        onClick={(e) => { if (mode === 'info') onOpen(); else if (mode === 'remark') setMode('edit'); e.stopPropagation() }}>
        <div className="flex h-6 items-center gap-2 text-micro font-semibold tracking-[0.12em] uppercase" style={{ color: ink }}>
          {TYPE_LABEL[node.type]}
          <button type="button" aria-label={remark ? 'Remark (edit)' : 'Add a remark'} aria-pressed={mode !== 'info'}
            onPointerEnter={showRemark} onPointerLeave={hideRemark} onFocus={showRemark} onBlur={hideRemark}
            onMouseDown={(e) => e.preventDefault() /* keep focus free for the editor that opens */}
            onClick={(e) => { e.stopPropagation(); setDraft(remark); setMode('edit') }}
            className={`ml-auto inline-flex h-6 items-center gap-1 rounded-full border px-2 text-micro font-medium tracking-normal normal-case transition-colors duration-150 ${mode !== 'info' ? 'border-accent/40 bg-accent/10 text-accent' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink'}`}>
            <HugeiconsIcon icon={NoteEditIcon} size={12} strokeWidth={1.8} />
            Remark
            {remark ? <span aria-hidden className="size-1.5 rounded-full bg-accent shadow-[0_0_6px_var(--color-accent)]" /> : null}
          </button>
        </div>

        <motion.div ref={body} className="relative mt-1 overflow-hidden" animate={{ height: lockH ?? 'auto' }} transition={{ duration: 0.22, ease: EASE }}
          onPointerEnter={() => { if (mode === 'remark') window.clearTimeout(leaveT.current) }} onPointerLeave={() => { if (mode === 'remark') hideRemark() }}>
          <AnimatePresence mode="popLayout" initial={false}>
            {mode === 'info' ? (
              <motion.div key="info" {...swap}>
                <div className="text-[14px] font-medium text-ink">{node.id}</div>
                <div className="mt-1 line-clamp-3 text-caption text-ink-2">{node.excerpt}</div>
                <div className="mt-2 text-micro text-ink-3">Click to open · hold the node for details</div>
              </motion.div>
            ) : mode === 'remark' ? (
              <motion.div key="remark" {...swap} className="flex h-full flex-col">
                <div className="text-micro font-semibold tracking-[0.12em] text-ink-3 uppercase">Your remark</div>
                {remark ? (
                  <div className="mt-1 min-h-0 flex-1 overflow-y-auto text-[13px] leading-relaxed whitespace-pre-wrap text-ink [scrollbar-width:thin]">{remark}</div>
                ) : (
                  <div className="mt-1 flex-1 text-caption text-ink-3">Nothing yet. Jot down why it matters to you, what to try, or where it fits.</div>
                )}
                <div className="mt-1.5 text-micro text-ink-3">{remark ? 'Click to edit' : 'Click to add a remark'}</div>
              </motion.div>
            ) : (
              <motion.div key="edit" {...swap} className="flex h-full flex-col gap-1.5">
                <textarea ref={area} autoFocus value={draft}
                  onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n) }} maxLength={2000} placeholder="Your remark on this idea…"
                  onChange={(e) => setDraft(e.target.value)} onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Escape') { e.preventDefault(); cancel() }
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save() }
                  }}
                  className="min-h-0 w-full flex-1 resize-none rounded-xl bg-white/[0.05] px-2.5 py-2 text-[13px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus-visible:outline-1 focus-visible:outline-accent/60" />
                <div className="flex items-center gap-1.5">
                  <span className="text-micro text-ink-3 tnum">⌘↵ to save · {draft.length}/2000</span>
                  <button type="button" onClick={(e) => { e.stopPropagation(); cancel() }}
                    className="ml-auto h-6 rounded-full px-2.5 text-micro font-medium text-ink-2 hover:bg-white/[0.06]">Cancel</button>
                  <button type="button" disabled={saving || draft.trim() === remark} onClick={(e) => { e.stopPropagation(); void save() }}
                    className="h-6 rounded-full bg-accent px-2.5 text-micro font-semibold text-black transition-opacity disabled:opacity-40">{saving ? 'Saving…' : 'Save'}</button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </div>
    </motion.div>
  )
})

/** The score floating above the card: the number in a glass disc, ringed by an arc that fills to it. */
export function scoreColor(score: number) {
  return score >= 70 ? '#D7FF5E' : score >= 45 ? '#FFC65C' : '#FF8A7A'
}

function ScoreHalo({ score }: { score: number }) {
  const gid = useId().replace(/:/g, '')
  const s = Math.max(0, Math.min(100, Math.round(score)))
  const [shown, setShown] = useState(0)
  useEffect(() => { const t = window.setTimeout(() => setShown(s), 60); return () => window.clearTimeout(t) }, [s])
  const color = scoreColor(s)
  const size = HALO, stroke = 3.5, r = (size - stroke) / 2 - 1
  return (
    <motion.div className="pointer-events-none relative" style={{ width: size, height: size }} aria-label={`Score ${s} of 100`} role="img"
      animate={{ y: [0, -3, 0] }} transition={{ duration: 3.4, repeat: Infinity, ease: 'easeInOut' }}>
      {/* soft glow + the shadow it casts, so it reads as floating */}
      <div className="absolute inset-1 rounded-full blur-md" style={{ background: color, opacity: 0.18 }} />
      <div className="absolute inset-0 rounded-full border border-white/10 bg-surface/85 shadow-[0_10px_24px_-8px_rgba(0,0,0,0.9)] backdrop-blur-xl" />
      <svg width={size} height={size} className="absolute inset-0 -rotate-90">
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.55} />
            <stop offset="100%" stopColor={color} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={stroke} />
        <motion.circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#${gid})`} strokeWidth={stroke} strokeLinecap="round"
          initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: s / 100, opacity: s ? 1 : 0 }}
          transition={{ duration: 0.9, ease: EASE, delay: 0.05 }} style={{ filter: `drop-shadow(0 0 4px ${color}88)` }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <NumberFlow value={shown} className="tnum text-[15px] font-semibold tracking-tight text-ink" />
      </div>
    </motion.div>
  )
}
