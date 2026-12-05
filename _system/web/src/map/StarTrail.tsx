import { useEffect, useRef } from 'react'

type Star = { x: number; y: number; vx: number; vy: number; r: number; born: number; life: number; hue: string; spark: boolean; tw: number }

// mostly white, a few faint blue and gold stars, like a real sky
const HUES = ['255,255,255', '255,255,255', '255,255,255', '200,220,255', '255,236,200']
const MAX = 280

/**
 * A trail of stars behind the pointer: each move scatters a few points of light that drift, twinkle
 * and fade within about a second. Its own canvas, under the panels and never in the way of input.
 * Draws only while stars are alive, so it costs nothing when the pointer is still, and each star
 * is a pre-rendered glow sprite (one per colour), so a busy trail stays cheap.
 */
export function StarTrail() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const c = ref.current!
    const ctx = c.getContext('2d')!
    let w = 0, h = 0, dpr = 1, raf = 0
    const stars: Star[] = []
    let last: { x: number; y: number; t: number } | null = null

    const size = () => {
      dpr = Math.min(devicePixelRatio || 1, 2)
      w = innerWidth; h = innerHeight
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr)
    }
    size()

    // one soft glow per colour, drawn once; a star is that sprite scaled and faded
    const SPRITE = 64
    const sprites = new Map<string, HTMLCanvasElement>()
    for (const hue of new Set(HUES)) {
      const sc = document.createElement('canvas')
      sc.width = sc.height = SPRITE
      const g = sc.getContext('2d')!
      const m = SPRITE / 2
      const grad = g.createRadialGradient(m, m, 0, m, m, m)
      grad.addColorStop(0, `rgba(${hue},0.9)`)
      grad.addColorStop(0.35, `rgba(${hue},0.25)`)
      grad.addColorStop(1, `rgba(${hue},0)`)
      g.fillStyle = grad
      g.fillRect(0, 0, SPRITE, SPRITE)
      sprites.set(hue, sc)
    }

    const spawn = (x: number, y: number, now: number, speed: number) => {
      const big = Math.random() < 0.08
      stars.push({
        x: x + (Math.random() - 0.5) * 10, y: y + (Math.random() - 0.5) * 10,
        vx: (Math.random() - 0.5) * 0.025, vy: (Math.random() - 0.5) * 0.025 + 0.004,
        r: big ? 1.4 + Math.random() * 0.9 : 0.35 + Math.random() * 0.9 * Math.min(1, 0.4 + speed),
        born: now, life: 650 + Math.random() * 750, hue: HUES[(Math.random() * HUES.length) | 0], spark: big,
        tw: Math.random() * Math.PI * 2,
      })
      if (stars.length > MAX) stars.splice(0, stars.length - MAX)
    }

    const tick = () => {
      const now = performance.now()
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'lighter'
      for (let i = stars.length - 1; i >= 0; i--) {
        const s = stars[i]
        const age = (now - s.born) / s.life
        if (age >= 1) { stars.splice(i, 1); continue }
        const dt = 16
        s.x += s.vx * dt; s.y += s.vy * dt
        const fade = age < 0.12 ? age / 0.12 : 1 - (age - 0.12) / 0.88
        const twinkle = 0.75 + 0.25 * Math.sin(now / 90 + s.tw)
        const a = Math.max(fade * twinkle, 0)
        const R = s.r * 4
        ctx.globalAlpha = a
        ctx.drawImage(sprites.get(s.hue)!, s.x - R, s.y - R, R * 2, R * 2)
        ctx.globalAlpha = 1
        if (s.spark) { // a four-point glint on the brighter ones
          ctx.strokeStyle = `rgba(${s.hue},${0.5 * a})`
          ctx.lineWidth = 0.6
          const L = s.r * 5 * (1 - age * 0.5)
          ctx.beginPath()
          ctx.moveTo(s.x - L, s.y); ctx.lineTo(s.x + L, s.y)
          ctx.moveTo(s.x, s.y - L); ctx.lineTo(s.x, s.y + L)
          ctx.stroke()
        }
      }
      ctx.globalCompositeOperation = 'source-over'
      raf = stars.length ? requestAnimationFrame(tick) : 0
    }

    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const now = performance.now()
      if (last) {
        const dx = e.clientX - last.x, dy = e.clientY - last.y
        const dist = Math.hypot(dx, dy)
        const speed = Math.min(dist / Math.max(now - last.t, 1) / 2, 1)
        const n = Math.min(Math.floor(dist / 9), 5) // fill fast strokes so the trail stays continuous
        for (let i = 0; i <= n; i++) {
          if (Math.random() < 0.55) spawn(last.x + (dx * i) / (n || 1), last.y + (dy * i) / (n || 1), now, speed)
        }
      }
      last = { x: e.clientX, y: e.clientY, t: now }
      if (!raf) raf = requestAnimationFrame(tick)
    }
    const leave = () => { last = null }
    addEventListener('pointermove', move, { passive: true })
    document.addEventListener('pointerleave', leave)
    addEventListener('resize', size)
    return () => {
      cancelAnimationFrame(raf)
      removeEventListener('pointermove', move)
      document.removeEventListener('pointerleave', leave)
      removeEventListener('resize', size)
    }
  }, [])
  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-[15] h-full w-full" />
}
