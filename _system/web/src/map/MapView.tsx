import { HugeiconsIcon } from '@hugeicons/react'
import { Add01Icon, CenterFocusIcon, Remove01Icon, SparklesIcon, ViewIcon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator } from '@/components/liquid-glass'
import { NEW_RING, RELATION_STYLE, TYPE_INK, TYPE_LABEL } from '@/lib/format'
import { api } from '@/lib/api'
import type { GraphData, GraphNode, NodeType } from '@/lib/types'
import { GraphEngine } from './engine'
import { HALO, HALO_GAP, HoverCard } from './HoverCard'

export interface MapHandle {
  flyTo: (id: string) => void
  ignite: (id: string) => void
  position: (id: string) => { x: number; y: number } | null
  fit: () => void
}

interface Props {
  graph: GraphData | null
  selected: string | null
  insetRight: number
  dimmed: boolean
  onOpen: (n: GraphNode) => void
  onPeek: (n: GraphNode, x: number, y: number) => void
  onBackground: () => void
  /** save the owner's remark on a node; resolves false if it failed */
  onRemark: (id: string, text: string) => Promise<boolean>
}

const warmed = new Map<string, number>()

export const MapView = forwardRef<MapHandle, Props>(function MapView({ graph, selected, insetRight, dimmed, onOpen, onPeek, onBackground, onRemark }, ref) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const engine = useRef<GraphEngine | null>(null)
  const [hover, setHover] = useState<{ n: GraphNode; x: number; y: number } | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const leader = useRef<SVGLineElement>(null)
  const leaderDot = useRef<SVGCircleElement>(null)
  const [hideWatched, setHideWatched] = useState(false)
  const [types, setTypes] = useState<Set<NodeType>>(new Set(['concept', 'tool', 'technique', 'idea']))
  const cb = useRef({ onOpen, onPeek, onBackground })
  cb.current = { onOpen, onPeek, onBackground }

  // The card is interactive (its Remark button), so it outlives the node hover: leaving the node
  // starts a short grace period the pointer can use to reach the card, and while the pointer is on
  // the card, or a remark is being edited, other nodes don't take it over.
  const engineHover = useRef<GraphNode | null>(null)
  const inside = useRef(false)
  const editing = useRef(false)
  const hideT = useRef(0)
  const settle = useCallback(() => {
    window.clearTimeout(hideT.current)
    if (inside.current || editing.current) return
    const n = engineHover.current
    if (n) setHover((h) => (h?.n.id === n.id ? h : { n, x: 0, y: 0 }))
    else hideT.current = window.setTimeout(() => { if (!inside.current && !editing.current) setHover(null) }, 280)
  }, [])
  useEffect(() => () => window.clearTimeout(hideT.current), [])

  useEffect(() => {
    const e = new GraphEngine(canvas.current!, {
      hover: (n) => { engineHover.current = n; settle() },
      click: (n) => cb.current.onOpen(n),
      longPress: (n, x, y) => { engineHover.current = null; inside.current = editing.current = false; setHover(null); cb.current.onPeek(n, x, y) },
      background: () => cb.current.onBackground(),
    })
    engine.current = e
    return () => e.destroy()
  }, [])

  useEffect(() => { if (graph) engine.current?.setData(graph.nodes, graph.edges) }, [graph])
  // the Obsidian pane (or devtools) can ask how the map is framed: {type: "brain-map:state?"}
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source === window.parent && e.data?.type === 'brain-map:state?' && engine.current)
        window.parent.postMessage({ type: 'brain-map:state', state: engine.current.debugState() }, '*')
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [])
  useEffect(() => { engine.current?.setSelected(selected) }, [selected])
  useEffect(() => { if (engine.current) engine.current.insetRight = insetRight }, [insetRight])
  const [vw, setVw] = useState(() => innerWidth)
  useEffect(() => { const r = () => setVw(innerWidth); addEventListener('resize', r); return () => removeEventListener('resize', r) }, [])
  // when the note panel leaves too little map, the chrome steps aside rather than piling up
  const cramped = insetRight > 0 && vw - insetRight < 520
  useEffect(() => {
    if (engine.current) engine.current.filter = (n) => types.has(n.type) && !(hideWatched && n.state === 'watched')
  }, [types, hideWatched])

  useImperativeHandle(ref, () => ({
    flyTo: (id) => engine.current?.flyTo(id),
    ignite: (id) => engine.current?.ignite(id),
    position: (id) => engine.current?.nodePosition(id) ?? null,
    fit: () => engine.current?.fit(),
  }), [])

  // Resting on a node for a moment resolves its Reel's stream link in the background, so the panel
  // plays at once when it is opened. At most one request per Reel per half hour, never for a pass-over.
  useEffect(() => {
    const code = hover?.n.reels?.[0]
    const r = code ? graph?.reels[code] : null
    if (!code || !r || r.kind === 'post' || r.has_preview || r.stream === false) return
    const t = window.setTimeout(() => {
      const last = warmed.get(code) ?? 0
      if (Date.now() - last < 30 * 60_000) return
      warmed.set(code, Date.now())
      void api.warmStream(code).catch(() => {})
    }, 700)
    return () => window.clearTimeout(t)
  }, [hover?.n.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // The hover card sits to the side of the node, in the free spot that covers the fewest nodes
  // and labels, and a thin line ties it back to its node. Placed once per hovered node so it stays put.
  useLayoutEffect(() => {
    if (!hover || !card.current || !engine.current) { setSpot(null); return }
    const lay = engine.current.screenLayout(hover.n.id)
    if (!lay) return
    const { width: cw, height: ch } = card.current.getBoundingClientRect()
    setSpot(placeCard(lay, cw, ch, HALO + HALO_GAP, { top: 76, bottom: 92, left: 12, right: innerWidth - insetRight - 12 }))
  }, [hover?.n.id, insetRight]) // eslint-disable-line react-hooks/exhaustive-deps

  // keep the connector on the node while the layout still moves (the card itself stays put)
  useEffect(() => {
    if (!spot || !hover) return
    let raf = 0
    const tick = () => {
      const lay = engine.current?.screenLayout(hover.n.id)
      if (lay && leader.current && leaderDot.current) {
        const { x: bx, w, h } = spot, by = spot.y + spot.top
        const to = { x: Math.max(bx, Math.min(lay.node.x, bx + w)), y: Math.max(by, Math.min(lay.node.y, spot.y + h)) }
        const dx = to.x - lay.node.x, dy = to.y - lay.node.y, len = Math.hypot(dx, dy) || 1
        leader.current.setAttribute('x1', String(lay.node.x + (dx / len) * (lay.node.r + 5)))
        leader.current.setAttribute('y1', String(lay.node.y + (dy / len) * (lay.node.r + 5)))
        leader.current.setAttribute('x2', String(to.x))
        leader.current.setAttribute('y2', String(to.y))
        leaderDot.current.setAttribute('cx', String(to.x))
        leaderDot.current.setAttribute('cy', String(to.y))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [spot, hover])

  const next = graph ? [...graph.nodes].filter((n) => n.state === 'new').sort((a, b) => b.score - a.score)[0] : undefined
  const counts = graph ? {
    new: graph.nodes.filter((n) => n.state === 'new').length,
    watched: graph.nodes.filter((n) => n.state === 'watched').length,
  } : { new: 0, watched: 0 }

  return (
    <div className="absolute inset-0">
      <canvas ref={canvas} className="absolute inset-0 h-full w-full touch-none transition-[filter,opacity] duration-500"
        style={{ cursor: 'grab', filter: dimmed ? 'blur(6px) saturate(0.7)' : undefined, opacity: dimmed ? 0.35 : 1 }} aria-label="Idea map" />

      <AnimatePresence>
        {hover && !dimmed ? (
          <HoverCard key={hover.n.id} ref={card} node={graph?.nodes.find((n) => n.id === hover.n.id) ?? hover.n}
            style={{ left: spot?.x ?? -9999, top: spot?.y ?? -9999, visibility: spot ? 'visible' : 'hidden' }}
            onOpen={() => { const n = hover.n; inside.current = editing.current = false; setHover(null); onOpen(n) }}
            onInside={(v) => { inside.current = v; settle() }}
            onEditing={(v) => { editing.current = v; settle() }}
            onWheel={(e) => canvas.current?.dispatchEvent(new WheelEvent('wheel', e.nativeEvent))}
            onSaveRemark={(text) => onRemark(hover.n.id, text)} />
        ) : null}
      </AnimatePresence>

      {hover && !dimmed && spot ? (
        <svg className="pointer-events-none absolute inset-0 z-[19] h-full w-full" aria-hidden>
          <line ref={leader} x1={spot.from.x} y1={spot.from.y} x2={spot.to.x} y2={spot.to.y} stroke={spot.color} strokeOpacity={0.85} strokeWidth={1.4} strokeDasharray="3 3" strokeLinecap="round" />
          <circle ref={leaderDot} cx={spot.to.x} cy={spot.to.y} r={2.6} fill={spot.color} />
        </svg>
      ) : null}

      {/* legend: node types (click to filter) and edge kinds */}
      <div className="absolute bottom-5 left-5 z-10 flex max-w-[calc(50%-150px)] flex-col gap-3 text-caption" style={{ opacity: dimmed || insetRight ? 0 : 1, pointerEvents: dimmed || insetRight ? 'none' : undefined, transition: 'opacity .3s' }}>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(TYPE_INK) as NodeType[]).map((t) => {
            const on = types.has(t)
            return (
              <button key={t} onClick={() => setTypes((s) => { const n = new Set(s); if (on && n.size > 1) n.delete(t); else n.add(t); return n })}
                className={`flex h-7 items-center gap-1.5 rounded-full border px-2.5 transition-colors ${on ? 'border-line-strong bg-white/[0.04] text-ink-2' : 'border-line text-ink-3 opacity-50'}`}>
                <span className="size-2 rounded-full" style={{ background: TYPE_INK[t] }} />{TYPE_LABEL[t]}s
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-micro text-ink-3">
          <span className="flex items-center gap-1.5"><span className="size-2.5 rounded-full border-[1.5px]" style={{ borderColor: NEW_RING, boxShadow: `0 0 6px ${NEW_RING}` }} />not opened · {counts.new}</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-ink-2" />opened</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-[#3a3f4b]" />watched · {counts.watched}</span>
          <span className="text-line-strong max-[1400px]:hidden">|</span>
          <span className="max-[1400px]:hidden">→ {RELATION_STYLE.implements.label} · {RELATION_STYLE.enables.label} · {RELATION_STYLE.applies.label} · {RELATION_STYLE.uses.label}</span>
          <span className="max-[1400px]:hidden">— related</span>
        </div>
      </div>

      <div className="absolute bottom-5 z-10 -translate-x-1/2 transition-[left,opacity] duration-200 ease-out"
        style={{ left: `calc((100% - ${insetRight}px) / 2)`, opacity: dimmed || cramped ? 0 : 1, pointerEvents: dimmed || cramped ? 'none' : undefined }}>
        <GlassButtonGroup material="clear" tint={0.5} aria-label="Map controls" className="text-ink">
          <GlassButtonGroupItem aria-label="Zoom out" onClick={() => engine.current?.zoom(1 / 1.3)}><HugeiconsIcon icon={Remove01Icon} /></GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="Fit the map" onClick={() => engine.current?.fit()}><HugeiconsIcon icon={CenterFocusIcon} /></GlassButtonGroupItem>
          <GlassButtonGroupItem aria-label="Zoom in" onClick={() => engine.current?.zoom(1.3)}><HugeiconsIcon icon={Add01Icon} /></GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem aria-label={hideWatched ? 'Show watched' : 'Hide watched'} aria-pressed={hideWatched} reveal={hideWatched ? 'Show watched' : 'Hide watched'}
            onClick={() => setHideWatched((v) => !v)}><HugeiconsIcon icon={ViewIcon} /></GlassButtonGroupItem>
          {next ? (
            <GlassButtonGroupItem reveal="Next best" aria-label={`Next best: ${next.id}`} onClick={() => { engine.current?.flyTo(next.id); onOpen(next) }}>
              <HugeiconsIcon icon={SparklesIcon} />
            </GlassButtonGroupItem>
          ) : null}
        </GlassButtonGroup>
      </div>
    </div>
  )
})

type Spot = { x: number; y: number; w: number; h: number; top: number; from: { x: number; y: number }; to: { x: number; y: number }; color: string }
type Layout = NonNullable<ReturnType<GraphEngine['screenLayout']>>

/** Try spots around the node at growing distances; keep the one that hides the fewest nodes
 *  (the node's own neighbours count most) and labels, preferring closer spots on a tie. */
function placeCard(lay: Layout, w: number, h: number, top: number, free: { top: number; bottom: number; left: number; right: number }): Spot {
  const { node } = lay
  const bottomLimit = innerHeight - free.bottom
  let best: { x: number; y: number; score: number } | null = null
  for (const d of [56, 96, 150, 220, 300]) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2
      const cx = node.x + Math.cos(ang) * (d + node.r + w / 2)
      const cy = node.y + Math.sin(ang) * (d + node.r + h / 2)
      const x = cx - w / 2, y = cy - h / 2
      if (x < free.left || x + w > free.right || y < free.top || y + h > bottomLimit) continue
      let score = d / 60
      for (const o of lay.others) {
        const m = o.r + 10
        if (o.x > x - m && o.x < x + w + m && o.y > y - m && o.y < y + h + m) score += o.near ? 40 : 12
      }
      for (const b of lay.labels) {
        if (b[0] < x + w && b[2] > x && b[1] < y + h && b[3] > y) score += 5
      }
      // never over the node itself or its own label
      if (node.x > x - node.r - 24 && node.x < x + w + node.r + 24 && node.y > y - node.r - 24 && node.y < y + h + node.r + 30) score += 500
      if (!best || score < best.score) best = { x, y, score }
    }
  }
  if (!best) best = { x: Math.max(free.left, Math.min(node.x + 40, free.right - w)), y: Math.max(free.top, Math.min(node.y + 40, bottomLimit - h)), score: 0 }
  // the line runs from the node's rim to the nearest point of the card (below its floating score)
  const to = { x: Math.max(best.x, Math.min(node.x, best.x + w)), y: Math.max(best.y + top, Math.min(node.y, best.y + h)) }
  const dx = to.x - node.x, dy = to.y - node.y, len = Math.hypot(dx, dy) || 1
  const from = { x: node.x + (dx / len) * (node.r + 4), y: node.y + (dy / len) * (node.r + 4) }
  return { x: best.x, y: best.y, w, h, top, from, to, color: lay.color }
}
