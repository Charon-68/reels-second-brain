// Brain Map graph engine: a d3-force simulation drawn on one Canvas2D, with a small camera.
// Imperative on purpose: React owns the chrome, this owns the frames.
//
// Frame budget (it also runs inside Obsidian, next to the editor): a full-rate redraw only while
// something moves (layout, camera, drag, hover fade, a node blooming in); the ambient motion that
// is left (the lights on directed edges, the breathing rings) redraws at 30 fps; with neither, it
// draws once and sleeps. Spheres and rings are pre-rendered sprites, label widths are cached, and
// the canvas resolution steps down if frames get slow on a weaker GPU.
//
// Node states (the single-accent rule: lime means "this needs you", nothing else glows):
//   new      never opened  → a breathing lime ring
//   opened   opened, not marked watched → plain
//   watched  marked watched → dimmed into the canvas
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force'
import { CANVAS, NEW_RING, TYPE_COLOR, hexToRgb, mix, rgba } from '@/lib/format'
import type { GraphEdge, GraphNode, NodeType } from '@/lib/types'

export interface SimNode extends SimulationNodeDatum {
  id: string
  data: GraphNode
  r: number
  born: number
  ignite?: number
  label: string
}
interface SimLink extends SimulationLinkDatum<SimNode> {
  data: GraphEdge
  source: SimNode
  target: SimNode
}

export interface EngineEvents {
  hover: (n: GraphNode | null, x: number, y: number) => void
  click: (n: GraphNode) => void
  longPress: (n: GraphNode, x: number, y: number) => void
  background: () => void
}

const LONG_PRESS_MS = 460
const MOVE_TOL = 6
const TYPE_ANCHOR: Record<NodeType, [number, number]> = {
  concept: [-1, -0.55], tool: [1, -0.4], technique: [0.75, 0.85], idea: [-0.8, 0.8],
}
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** The length an edge wants to be. Weaker links sit further apart. */
export const restLength = (l: SimLink) => 110 + (1 - l.data.weight) * 170 + (l.source.r + l.target.r)

export class GraphEngine {
  private ctx: CanvasRenderingContext2D
  private sim: Simulation<SimNode, SimLink>
  private nodes: SimNode[] = []
  private links: SimLink[] = []
  private byId = new Map<string, SimNode>()
  private neighbors = new Map<string, Set<string>>()
  private cam = { x: 0, y: 0, k: 1 }
  private camTarget: { x: number; y: number; k: number } | null = null
  private w = 0
  private h = 0
  private dpr = 1
  private raf = 0
  private hovered: SimNode | null = null
  private selected: string | null = null
  private focus = 0 // 0..1 how much non-neighbours are faded
  private pointer: { id: number; x: number; y: number; node: SimNode | null; t: number; moved: boolean; timer: number; fired: boolean; panFrom?: { x: number; y: number } } | null = null
  private pressNode: SimNode | null = null
  private pressStart = 0
  private started = performance.now()
  private firstData = true
  /** keep framing the graph while the boot simulation settles, until the user takes the camera */
  private autoFit = true
  private frameNo = 0
  private dragging = false
  private springTimer = 0
  private ro: ResizeObserver
  filter: (n: GraphNode) => boolean = () => true
  insetRight = 0
  private labelBoxes: [number, number, number, number][] = []
  private fitWhenVisible = false
  private autoFitUntil = 0
  // render-on-demand bookkeeping
  private dirty = true
  private lastDraw = 0
  private lastInput = 0
  private lastTouch = 0
  private appearUntil = 0
  private igniteUntil = 0
  private lastFilter: ((n: GraphNode) => boolean) | null = null
  private lastInset = -1
  private drawEma = 0
  private dprCap = 2
  private slowSince = 0
  private sprites = new Map<string, HTMLCanvasElement>()
  private textW = new Map<string, number>()
  private topIds: Set<string> = new Set()
  private topKey = ''

  constructor(private canvas: HTMLCanvasElement, private ev: EngineEvents) {
    this.ctx = canvas.getContext('2d')!
    this.sim = forceSimulation<SimNode, SimLink>()
      // long edges and strong repulsion: a spread-out map that reads without clutter
      .force('charge', forceManyBody<SimNode>().strength((n) => -420 - n.r * 14).distanceMax(1100))
      .force('link', forceLink<SimNode, SimLink>().id((n) => n.id)
        .distance((l) => restLength(l))
        .strength((l) => 0.22 + l.data.weight * 0.45))
      .force('collide', forceCollide<SimNode>().radius((n) => n.r + 22).strength(0.9))
      .force('x', forceX<SimNode>((n) => TYPE_ANCHOR[n.data.type][0] * 300).strength((n) => (n.data.degree ? 0.035 : 0.25)))
      .force('y', forceY<SimNode>((n) => TYPE_ANCHOR[n.data.type][1] * 260).strength((n) => (n.data.degree ? 0.045 : 0.25)))
      .alphaDecay(0.022)
      .velocityDecay(0.32)
      .stop()
    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(canvas)
    this.resize()
    this.bind()
    document.addEventListener('visibilitychange', this.onVisible)
    this.loop()
  }

  destroy() {
    cancelAnimationFrame(this.raf)
    this.ro.disconnect()
    this.sim.stop()
    document.removeEventListener('visibilitychange', this.onVisible)
  }

  /** Something outside the engine changed what should be on screen: draw on the next frame. */
  invalidate() {
    this.dirty = true
  }
  private onVisible = () => { this.dirty = true }

  // ------------------------------------------------------------ data
  setData(nodes: GraphNode[], edges: GraphEdge[]) {
    const now = performance.now()
    const prev = this.byId
    const next = new Map<string, SimNode>()
    const R = Math.min(this.w, this.h) * 0.9 || 700
    for (const [i, d] of nodes.entries()) {
      const old = prev.get(d.id)
      const r = 5.5 + Math.sqrt(d.degree) * 2.1 + (d.score / 100) * 4
      if (old) {
        old.data = d
        old.r = r
        next.set(d.id, old)
      } else {
        // first load: scattered far out, converging (the constellation boot). Later: born near a neighbour.
        const nb = edges.find((e) => e.source === d.id || e.target === d.id)
        const anchor = nb ? prev.get(nb.source === d.id ? nb.target : nb.source) : undefined
        const a = (i / nodes.length) * Math.PI * 2 + Math.random()
        const n: SimNode = {
          id: d.id, data: d, r, label: d.id,
          x: anchor ? anchor.x! + (Math.random() - 0.5) * 30 : Math.cos(a) * R * (0.8 + Math.random() * 0.6),
          y: anchor ? anchor.y! + (Math.random() - 0.5) * 30 : Math.sin(a) * R * (0.8 + Math.random() * 0.6),
          born: this.firstData ? now + i * 14 : now,
        }
        next.set(d.id, n)
      }
    }
    this.byId = next
    this.nodes = [...next.values()]
    this.links = edges
      .filter((e) => next.has(e.source) && next.has(e.target))
      .map((e) => ({ data: e, source: next.get(e.source)!, target: next.get(e.target)! }))
    this.neighbors = new Map()
    for (const l of this.links) {
      if (!this.neighbors.has(l.source.id)) this.neighbors.set(l.source.id, new Set())
      if (!this.neighbors.has(l.target.id)) this.neighbors.set(l.target.id, new Set())
      this.neighbors.get(l.source.id)!.add(l.target.id)
      this.neighbors.get(l.target.id)!.add(l.source.id)
    }
    this.sim.nodes(this.nodes)
    ;(this.sim.force('link') as ReturnType<typeof forceLink<SimNode, SimLink>>).links(this.links)
    const added = this.nodes.length !== prev.size || this.firstData
    this.sim.alpha(this.firstData ? 1 : added ? 0.5 : 0.08).restart()
    this.appearUntil = Math.max(this.appearUntil, ...this.nodes.map((n) => n.born + 720))
    this.topKey = ''
    this.dirty = true
    if (this.firstData) {
      this.firstData = false
      this.started = now
    }
  }

  setSelected(id: string | null) {
    this.selected = id
    this.dirty = true
  }
  ignite(id: string) {
    const n = this.byId.get(id)
    if (n) {
      n.ignite = performance.now()
      this.igniteUntil = n.ignite + 700
    }
  }
  /** Where things are on screen right now, so overlays can sit where they hide nothing. */
  screenLayout(id: string) {
    const me = this.byId.get(id)
    if (!me) return null
    const near = this.neighbors.get(id)
    const at = (n: SimNode) => ({ ...this.toScreen(n.x!, n.y!), r: n.r * this.cam.k })
    return {
      node: at(me),
      others: this.nodes.filter((n) => n !== me && this.filter(n.data)).map((n) => ({ ...at(n), near: near?.has(n.id) ?? false })),
      labels: this.labelBoxes,
      color: TYPE_COLOR[me.data.type],
    }
  }
  /** Camera and canvas numbers, for diagnosing an embed (the Obsidian pane asks for these). */
  debugState() {
    const xs = this.nodes.map((n) => n.x!), ys = this.nodes.map((n) => n.y!)
    return { w: this.w, h: this.h, cam: this.cam, camTarget: this.camTarget, autoFit: this.autoFit, alpha: this.sim.alpha(),
      nodes: this.nodes.length, spanX: [Math.min(...xs), Math.max(...xs)], spanY: [Math.min(...ys), Math.max(...ys)],
      insetRight: this.insetRight, raf: this.frameNo, dpr: this.dpr, drawMs: +this.drawEma.toFixed(2), sprites: this.sprites.size }
  }
  nodePosition(id: string) {
    const n = this.byId.get(id)
    return n ? this.toScreen(n.x!, n.y!) : null
  }

  // ------------------------------------------------------------ camera
  private toScreen(x: number, y: number) {
    return { x: (x - this.cam.x) * this.cam.k + this.w / 2, y: (y - this.cam.y) * this.cam.k + this.h / 2 }
  }
  private toWorld(x: number, y: number) {
    return { x: (x - this.w / 2) / this.cam.k + this.cam.x, y: (y - this.h / 2) / this.cam.k + this.cam.y }
  }
  flyTo(id: string, k?: number) {
    const n = this.byId.get(id)
    if (!n) return
    const kk = k ?? Math.max(this.cam.k, 1.15)
    // keep the node centred in the part of the screen the side panel leaves free
    this.camTarget = { x: n.x! + this.insetRight / 2 / kk, y: n.y!, k: kk }
  }
  fit(ms = 600) {
    const vis = this.nodes.filter((n) => this.filter(n.data))
    // a hidden pane (e.g. an Obsidian tab in the background) measures 0x0: fit later, not to nothing
    if (!vis.length || this.w - this.insetRight < 120 || this.h < 120) { this.fitWhenVisible = true; return }
    const xs = vis.map((n) => n.x!)
    const ys = vis.map((n) => n.y!)
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    // free area: below the top bar (72px), above the bottom controls (~84px), left of the panel
    const TOP = 72, BOTTOM = 84, PAD = 56
    const free = this.w - this.insetRight - PAD * 2
    const freeH = this.h - TOP - BOTTOM - PAD * 2
    const k = Math.max(Math.min(free / Math.max(x1 - x0, 1), freeH / Math.max(y1 - y0, 1), 1.6), 0.15)
    this.camTarget = { x: (x0 + x1) / 2 + this.insetRight / 2 / k, y: (y0 + y1) / 2 - (TOP - BOTTOM) / 2 / k, k }
    if (ms === 0) this.cam = { ...this.camTarget } // jump: there is nothing on screen to animate from
  }
  zoom(f: number) {
    const k = Math.min(Math.max(this.cam.k * f, 0.25), 4)
    this.camTarget = { x: this.cam.x, y: this.cam.y, k }
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect()
    const wasHidden = this.w < 120 || this.h < 120
    if ((this.fitWhenVisible || wasHidden) && r.width >= 120 && r.height >= 120 && this.nodes.length) {
      // shown at last (e.g. an Obsidian tab brought to the front): frame the map at once, and keep
      // framing it for a moment while the layout finishes
      this.fitWhenVisible = false
      this.autoFit = true
      this.autoFitUntil = performance.now() + 2500
      requestAnimationFrame(() => this.fit(0))
    }
    this.dpr = Math.min(window.devicePixelRatio || 1, this.dprCap)
    this.w = r.width
    this.h = r.height
    this.canvas.width = Math.round(r.width * this.dpr)
    this.canvas.height = Math.round(r.height * this.dpr)
    this.dirty = true
  }

  // ------------------------------------------------------------ input
  private hit(x: number, y: number): SimNode | null {
    const p = this.toWorld(x, y)
    let best: SimNode | null = null
    let bd = Infinity
    for (const n of this.nodes) {
      if (!this.filter(n.data)) continue
      const d = Math.hypot(n.x! - p.x, n.y! - p.y)
      const reach = n.r + 6 / this.cam.k
      if (d < reach && d < bd) {
        bd = d
        best = n
      }
    }
    return best
  }

  private bind() {
    const c = this.canvas
    // position inside the canvas from clientX/Y (offsetX is wrong for some synthetic and
    // high-DPI events)
    const at = (e: MouseEvent) => {
      const r = c.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      try { c.setPointerCapture(e.pointerId) } catch { /* synthetic or already-released pointer */ }
      const node = this.hit(at(e).x, at(e).y)
      this.pointer = { id: e.pointerId, ...at(e), node, t: performance.now(), moved: false, fired: false, timer: 0,
        panFrom: { x: this.cam.x, y: this.cam.y } }
      this.camTarget = null
      this.autoFit = false
      if (node) {
        this.pressNode = node
        this.pressStart = performance.now()
        this.pointer.timer = window.setTimeout(() => {
          if (!this.pointer || this.pointer.moved) return
          this.pointer.fired = true
          this.pressNode = null
          navigator.vibrate?.(8)
          const s = this.toScreen(node.x!, node.y!)
          this.ev.longPress(node.data, s.x, s.y)
        }, LONG_PRESS_MS)
      }
    })
    c.addEventListener('pointermove', (e) => {
      this.lastTouch = performance.now()
      const p = this.pointer
      if (!p) {
        const n = this.hit(at(e).x, at(e).y)
        if (n !== this.hovered) {
          this.hovered = n
          c.style.cursor = n ? 'pointer' : 'grab'
        }
        this.ev.hover(n?.data ?? null, at(e).x, at(e).y)
        return
      }
      const pt = at(e)
      const dx = pt.x - p.x
      const dy = pt.y - p.y
      if (!p.moved && Math.hypot(dx, dy) > MOVE_TOL) {
        p.moved = true
        clearTimeout(p.timer)
        this.pressNode = null
        this.ev.hover(null, 0, 0)
      }
      if (!p.moved) return
      if (p.node) {
        const w = this.toWorld(pt.x, pt.y)
        p.node.fx = w.x
        p.node.fy = w.y
        if (!this.dragging) {
          this.dragging = true
          clearTimeout(this.springTimer)
          this.sim.velocityDecay(0.14) // springy: neighbours lag, stretch and wobble
        }
        this.sim.alphaTarget(0.35).restart()
        c.style.cursor = 'grabbing'
      } else if (p.panFrom) {
        this.lastInput = performance.now()
        this.cam.x = p.panFrom.x - dx / this.cam.k
        this.cam.y = p.panFrom.y - dy / this.cam.k
        c.style.cursor = 'grabbing'
      }
    })
    const end = (e: PointerEvent) => {
      const p = this.pointer
      if (!p || p.id !== e.pointerId) return
      clearTimeout(p.timer)
      this.pressNode = null
      if (p.node && p.moved) {
        p.node.fx = null
        p.node.fy = null
        this.dragging = false
        // let go: the edges pull it back with a little overshoot, then the damping returns
        this.sim.alpha(Math.max(this.sim.alpha(), 0.45)).alphaTarget(0).restart()
        this.springTimer = window.setTimeout(() => this.sim.velocityDecay(0.32), 1400)
      }
      if (!p.moved && !p.fired && e.type === 'pointerup') {
        if (p.node) this.ev.click(p.node.data)
        else this.ev.background()
      }
      this.pointer = null
      c.style.cursor = this.hovered ? 'pointer' : 'grab'
    }
    c.addEventListener('pointerup', end)
    c.addEventListener('pointercancel', end)
    c.addEventListener('pointerleave', () => {
      if (!this.pointer) {
        this.hovered = null
        this.ev.hover(null, 0, 0)
      }
    })
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const n = this.hit(at(e).x, at(e).y)
      if (n) {
        const s = this.toScreen(n.x!, n.y!)
        this.ev.longPress(n.data, s.x, s.y)
      }
    })
    c.addEventListener('wheel', (e) => {
      e.preventDefault()
      this.lastInput = performance.now()
      this.camTarget = null
      this.autoFit = false
      // two-finger swipe, pinch or mouse wheel: zoom around the pointer. Drag the background to pan.
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      const q = at(e)
      const before = this.toWorld(q.x, q.y)
      this.cam.k = Math.min(Math.max(this.cam.k * Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0022)), 0.15), 4)
      const after = this.toWorld(q.x, q.y)
      this.cam.x += before.x - after.x
      this.cam.y += before.y - after.y
    }, { passive: false })
  }

  // ------------------------------------------------------------ drawing
  private loop = () => {
    this.raf = requestAnimationFrame(this.loop)
    if (this.w < 2 || this.h < 2) return // hidden pane: nothing to draw
    const now = performance.now()
    const simming = this.sim.alpha() > this.sim.alphaMin()
    if (simming) this.sim.tick()
    if (this.autoFit && !this.firstData && ++this.frameNo % 6 === 0) {
      this.fit()
      // stop once the layout has settled (alpha decays by tick, so a throttled tab just takes longer)
      if (this.sim.alpha() < 0.03 && now > this.autoFitUntil) this.autoFit = false
    }
    if (this.camTarget) {
      const t = this.camTarget
      const s = 0.12
      this.cam.x += (t.x - this.cam.x) * s
      this.cam.y += (t.y - this.cam.y) * s
      this.cam.k += (t.k - this.cam.k) * s
      if (Math.abs(t.x - this.cam.x) < 0.3 && Math.abs(t.y - this.cam.y) < 0.3 && Math.abs(t.k - this.cam.k) < 0.002) this.camTarget = null
    }
    const want = this.hovered ? 1 : 0
    const fading = Math.abs(want - this.focus) > 0.003
    this.focus = fading ? this.focus + (want - this.focus) * 0.18 : want
    if (this.filter !== this.lastFilter || this.insetRight !== this.lastInset) {
      this.lastFilter = this.filter
      this.lastInset = this.insetRight
      this.topKey = ''
      this.dirty = true
    }
    const moving = this.dirty || simming || fading || this.autoFit || !!this.camTarget || this.dragging || !!this.pointer ||
      !!this.pressNode || now < this.appearUntil || now < this.igniteUntil || now - this.lastInput < 160
    if (!moving) {
      // only ambient motion left: the edge lights and breathing rings are smooth at 30 fps. When
      // you are working elsewhere (typing in a note beside the Obsidian pane, another window in
      // front) and have not touched the map for a while, it holds still and costs nothing.
      if (!this.ambient() || now - this.lastDraw < 32) return
      if (!document.hasFocus() && now - Math.max(this.lastInput, this.lastTouch) > 12000) return
    }
    this.dirty = false
    this.lastDraw = now
    const t0 = performance.now()
    this.draw(now)
    this.watchSpeed(performance.now() - t0, now)
  }

  /** Is anything still animating on its own (lights on directed edges, rings on unopened nodes)? */
  private ambient() {
    if (reduceMotion()) return false
    for (const n of this.nodes) if (n.data.state === 'new' && this.filter(n.data)) return true
    for (const l of this.links) if (l.data.directed && this.filter(l.source.data) && this.filter(l.target.data)) return true
    return false
  }

  /** A weaker GPU (or a big Retina pane inside Obsidian): if frames take too long for a couple of
   *  seconds, draw at a lower resolution. Steps: 2x → 1.5x → 1.25x. */
  private watchSpeed(ms: number, now: number) {
    this.drawEma = this.drawEma ? this.drawEma * 0.92 + ms * 0.08 : ms
    if (this.drawEma > 11 && this.dprCap > 1.25 && (window.devicePixelRatio || 1) > 1.25) {
      if (!this.slowSince) this.slowSince = now
      else if (now - this.slowSince > 2000) {
        this.dprCap = this.dprCap > 1.5 ? 1.5 : 1.25
        this.slowSince = 0
        this.drawEma = 0
        this.resize()
      }
    } else this.slowSince = 0
  }

  // ------------------------------------------------------------ sprites
  /** Pre-rendered sphere (+ rim and glow), sized in device pixels on a ~6% log scale, so a frame
   *  draws images instead of building two gradients per node. */
  private sphere(base: string, watched: boolean, rDev: number) {
    const q = Math.max(1.5, 2 ** (Math.round(Math.log2(rDev) * 12) / 12))
    const key = `s|${base}|${watched ? 1 : 0}|${q.toFixed(2)}`
    let c = this.sprites.get(key)
    if (!c) {
      if (this.sprites.size > 900) this.sprites.clear()
      const reach = watched ? q + 1 : q * 2.2
      const side = Math.ceil(reach * 2) + 4
      c = document.createElement('canvas')
      c.width = c.height = side
      const g = c.getContext('2d')!
      const x = side / 2, y = side / 2, r = q
      const fill = watched ? mix(base, CANVAS, 0.62) : base
      const [cr, cg, cb] = watched ? hexToRgb('#3a3f4b') : hexToRgb(base)
      const grad = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r)
      grad.addColorStop(0, watched ? mix(base, CANVAS, 0.45) : `rgb(${Math.min(cr + 95, 255)},${Math.min(cg + 95, 255)},${Math.min(cb + 95, 255)})`)
      grad.addColorStop(0.5, fill)
      grad.addColorStop(1, watched ? mix(base, CANVAS, 0.75) : mix(base, CANVAS, 0.2))
      g.fillStyle = grad
      g.beginPath()
      g.arc(x, y, r, 0, Math.PI * 2)
      g.fill()
      if (!watched) {
        g.strokeStyle = rgba(mix(base, '#ffffff', 0.55), 0.55)
        g.lineWidth = Math.max(0.6, r * 0.09)
        g.stroke()
        g.globalCompositeOperation = 'lighter' // soft glow in the node's own colour
        const glow = g.createRadialGradient(x, y, r * 0.6, x, y, r * 2.2)
        glow.addColorStop(0, rgba(base, 0.28))
        glow.addColorStop(1, rgba(base, 0))
        g.fillStyle = glow
        g.beginPath()
        g.arc(x, y, r * 2.2, 0, Math.PI * 2)
        g.fill()
      }
      this.sprites.set(key, c)
    }
    return { c, q }
  }

  /** The lime ring of an unopened node with its glow (a canvas shadow is far too slow per frame). */
  private ring(radiusDev: number, widthDev: number, blurDev: number) {
    const b = (v: number) => 2 ** (Math.round(Math.log2(Math.max(v, 0.5)) * 10) / 10)
    const R = b(radiusDev), W = b(widthDev), B = b(blurDev)
    const key = `r|${R.toFixed(2)}|${W.toFixed(2)}|${B.toFixed(2)}`
    let c = this.sprites.get(key)
    if (!c) {
      if (this.sprites.size > 900) this.sprites.clear()
      const side = Math.ceil((R + W + B * 1.5) * 2) + 4
      c = document.createElement('canvas')
      c.width = c.height = side
      const g = c.getContext('2d')!
      g.shadowColor = rgba(NEW_RING, 0.55)
      g.shadowBlur = B
      g.strokeStyle = rgba(NEW_RING, 0.9)
      g.lineWidth = W
      g.beginPath()
      g.arc(side / 2, side / 2, R, 0, Math.PI * 2)
      g.stroke()
      this.sprites.set(key, c)
    }
    return { c, R }
  }

  private measure(font: string, text: string) {
    const key = font + '|' + text
    let w = this.textW.get(key)
    if (w === undefined) {
      this.ctx.font = font
      w = this.ctx.measureText(text).width
      if (this.textW.size > 4000) this.textW.clear()
      this.textW.set(key, w)
    }
    return w
  }

  private draw(now: number) {
    const { ctx, dpr, cam } = this
    const still = reduceMotion()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.w, this.h)
    ctx.save()
    ctx.translate(this.w / 2, this.h / 2)
    ctx.scale(cam.k, cam.k)
    ctx.translate(-cam.x, -cam.y)

    const focusId = this.hovered?.id ?? null
    const near = focusId ? this.neighbors.get(focusId) ?? new Set<string>() : null
    const sel = this.selected
    const selNear = sel ? this.neighbors.get(sel) ?? new Set<string>() : null
    const lit = (id: string) => !near || id === focusId || near.has(id)
    const fadeFor = (id: string) => 1 - this.focus * (lit(id) ? 0 : 0.85)
    const appear = (n: SimNode) => Math.min(Math.max((now - n.born) / 700, 0), 1)

    // ---- edges
    for (const l of this.links) {
      const a = l.source
      const b = l.target
      if (!this.filter(a.data) || !this.filter(b.data)) continue
      const hot = (focusId && (a.id === focusId || b.id === focusId)) || (sel && (a.id === sel || b.id === sel))
      const alpha = Math.min(appear(a), appear(b)) * (hot ? 0.75 : 0.11 + l.data.weight * 0.08) * (hot ? 1 : 1 - this.focus * 0.8)
      if (alpha < 0.01 && !this.dragging) continue
      const dx = b.x! - a.x!
      const dy = b.y! - a.y!
      const len = Math.hypot(dx, dy) || 1
      const ux = dx / len
      const uy = dy / len
      const x0 = a.x! + ux * (a.r + 2)
      const y0 = a.y! + uy * (a.r + 2)
      const x1 = b.x! - ux * (b.r + (l.data.directed ? 5 : 2))
      const y1 = b.y! - uy * (b.r + (l.data.directed ? 5 : 2))
      // a stretched spring glows: brighter, warmer and thinner the further it is pulled past its rest length
      const tension = this.dragging ? Math.min(Math.max((len / restLength(l) - 1) / 0.9, 0), 1) : 0
      const col = tension > 0.05 ? mix('#ffffff', TYPE_COLOR[a.data.type], tension) : hot ? TYPE_COLOR[a.data.type] : '#ffffff'
      const ea = Math.max(alpha, tension * 0.85)
      ctx.strokeStyle = rgba(col, ea)
      ctx.lineWidth = ((hot ? 1.4 : 0.8 + l.data.weight * 0.9) * (1 - tension * 0.35)) / Math.sqrt(cam.k)
      const dashed = l.data.kind === 'alternative_to'
      if (dashed) ctx.setLineDash([4 / cam.k, 4 / cam.k])
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
      if (dashed) ctx.setLineDash([])
      if (l.data.directed) {
        const s = (hot ? 6 : 4.5) / Math.sqrt(cam.k)
        ctx.fillStyle = rgba(col, Math.min(alpha * 1.4, 1))
        ctx.beginPath()
        ctx.moveTo(x1 + ux * s * 0.6, y1 + uy * s * 0.6)
        ctx.lineTo(x1 - ux * s - uy * s * 0.55, y1 - uy * s + ux * s * 0.55)
        ctx.lineTo(x1 - ux * s + uy * s * 0.55, y1 - uy * s - ux * s * 0.55)
        ctx.closePath()
        ctx.fill()
        // a light travelling from the tool to its use case
        if (!still) {
          const speed = hot ? 0.00045 : 0.00018
          const p = ((now * speed + (a.id.length * 0.137) % 1) % 1)
          const px = x0 + (x1 - x0) * p
          const py = y0 + (y1 - y0) * p
          const ga = alpha * (hot ? 1.2 : 1.6) * Math.sin(p * Math.PI)
          ctx.fillStyle = rgba(hot ? col : '#ffffff', Math.min(ga, 0.9))
          ctx.beginPath()
          ctx.arc(px, py, (hot ? 2.1 : 1.3) / Math.sqrt(cam.k), 0, Math.PI * 2)
          ctx.fill()
        }
      }
      if (hot && focusId && cam.k > 0.6) {
        ctx.save()
        ctx.translate((x0 + x1) / 2, (y0 + y1) / 2)
        let ang = Math.atan2(dy, dx)
        if (ang > Math.PI / 2 || ang < -Math.PI / 2) ang += Math.PI
        ctx.rotate(ang)
        ctx.font = `500 ${10 / cam.k}px Geist, system-ui`
        ctx.textAlign = 'center'
        ctx.fillStyle = rgba('#ffffff', 0.55 * this.focus)
        ctx.fillText(l.data.label, 0, -4 / cam.k)
        ctx.restore()
      }
    }

    // ---- nodes
    const pressT = this.pressNode ? Math.min((now - this.pressStart) / LONG_PRESS_MS, 1) : 0
    for (const n of this.nodes) {
      if (!this.filter(n.data)) continue
      const ap = appear(n)
      if (ap <= 0) continue
      const ease = 1 - Math.pow(1 - ap, 3)
      const fade = fadeFor(n.id) * ease
      const base = TYPE_COLOR[n.data.type]
      const watched = n.data.state === 'watched'
      const isNew = n.data.state === 'new'
      let r = n.r * (0.4 + 0.6 * ease)
      if (this.pressNode === n) r *= 1 - 0.08 * pressT
      if (focusId === n.id) r *= 1.12
      const x = n.x!
      const y = n.y!

      ctx.globalAlpha = fade
      // selection halo
      if (sel === n.id) {
        ctx.fillStyle = rgba(base, 0.14)
        ctx.beginPath()
        ctx.arc(x, y, r + 14, 0, Math.PI * 2)
        ctx.fill()
      }
      // unopened: breathing white ring
      if (isNew) {
        const breath = still ? 0.8 : 0.6 + 0.4 * (0.5 + 0.5 * Math.sin((now - n.born) / 382))
        const sc = cam.k * dpr
        const { c, R } = this.ring((r + 4.5) * sc, 1.8 * sc, 12 * cam.k * dpr)
        const size = (c.width / R) * (r + 4.5)
        ctx.globalAlpha = fade * breath
        ctx.drawImage(c, x - size / 2, y - size / 2, size, size)
        ctx.globalAlpha = fade
      }
      // ignition: the ring collapses inward and flashes the node's colour once
      if (n.ignite) {
        const t = (now - n.ignite) / 650
        if (t < 1) {
          ctx.strokeStyle = rgba(NEW_RING, 1 - t)
          ctx.lineWidth = 2
          ctx.beginPath()
          ctx.arc(x, y, r + 4.5 + (1 - t) * 0 - t * 4, 0, Math.PI * 2)
          ctx.stroke()
          ctx.fillStyle = rgba(base, 0.35 * (1 - t))
          ctx.beginPath()
          ctx.arc(x, y, r + 10 * t, 0, Math.PI * 2)
          ctx.fill()
        } else n.ignite = undefined
      }
      // lit sphere (+ rim and glow), from the sprite cache
      const { c: sp, q } = this.sphere(base, watched, r * cam.k * dpr)
      const size = (sp.width / q) * r
      ctx.drawImage(sp, x - size / 2, y - size / 2, size, size)
      // long-press progress arc
      if (this.pressNode === n && pressT > 0.08) {
        ctx.strokeStyle = rgba('#ffffff', 0.85)
        ctx.lineWidth = 2
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.arc(x, y, r + 8, -Math.PI / 2, -Math.PI / 2 + pressT * Math.PI * 2)
        ctx.stroke()
        ctx.lineCap = 'butt'
      }
      ctx.globalAlpha = 1
    }
    ctx.restore()

    // ---- labels in screen space (constant size)
    const topKey = `${this.nodes.length}`
    if (this.topKey !== topKey) {
      this.topKey = topKey
      this.topIds = new Set([...this.nodes].filter((n) => this.filter(n.data)).sort((a, b) => b.data.score - a.data.score).slice(0, 10).map((n) => n.id))
    }
    const top = this.topIds
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    // Most important first (focused / selected, then its neighbours, then by score); a label
    // that would collide with one already placed is skipped, so dense clusters stay legible.
    const rank = (n: SimNode) => (n.id === focusId || n.id === sel ? 3 : near?.has(n.id) || selNear?.has(n.id) ? 2 : 1) * 1000 + n.data.score
    const placed: [number, number, number, number][] = []
    const cands = this.nodes.filter((n) => this.filter(n.data)).sort((a, b) => rank(b) - rank(a))
    for (const n of cands) {
      const show = cam.k > 1.25 || top.has(n.id) || n.id === focusId || n.id === sel || (near?.has(n.id) ?? false) || (selNear?.has(n.id) && !near)
      if (!show) continue
      const ap = appear(n)
      const s = this.toScreen(n.x!, n.y!)
      if (s.x < -100 || s.x > this.w + 100 || s.y < -40 || s.y > this.h + 40) continue
      const watched = n.data.state === 'watched'
      const strong = n.id === focusId || n.id === sel
      const font = `${strong ? 600 : 500} ${strong ? 13 : 11.5}px Geist, system-ui`
      ctx.font = font
      const y = s.y + n.r * cam.k + (n.data.state === 'new' ? 9 : 6)
      const w = this.measure(font, n.label)
      const box: [number, number, number, number] = [s.x - w / 2 - 3, y - 1, s.x + w / 2 + 3, y + (strong ? 16 : 14)]
      if (!strong && placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue
      placed.push(box)
      const a = ap * fadeFor(n.id) * (strong ? 1 : watched ? 0.45 : 0.78)
      ctx.lineWidth = 4
      ctx.strokeStyle = rgba(CANVAS, 0.85 * a)
      ctx.strokeText(n.label, s.x, y)
      ctx.fillStyle = rgba(strong ? '#ffffff' : '#c9cdd6', a)
      ctx.fillText(n.label, s.x, y)
    }
    this.labelBoxes = placed
  }
}
