import type { NodeType, RelationKind } from './types'

export const TYPE_COLOR: Record<NodeType, string> = {
  concept: '#1A4D8E',
  tool: '#7ED321',
  technique: '#F5A623',
  idea: '#C30D6B',
}
export const TYPE_LABEL: Record<NodeType, string> = {
  concept: 'Concept',
  tool: 'Tool',
  technique: 'Technique',
  idea: 'Idea',
}
export const ACCENT = '#D7FF5E'
export const CANVAS = '#000000'
/** the "never opened" ring: white, so it reads against every node colour */
export const NEW_RING = '#FFFFFF'
export const DANGER = '#D0021B'
/** a lighter tint of a node colour for text and dots on black (navy and magenta are too dark as text) */
export const TYPE_INK: Record<NodeType, string> = { concept: '#5B8FD9', tool: '#7ED321', technique: '#F5A623', idea: '#E2509A' }

export const RELATION_STYLE: Record<RelationKind, { label: string; dash?: number[]; verb: string }> = {
  implements: { label: 'implements', verb: 'implements' },
  enables: { label: 'enables', verb: 'enables' },
  uses: { label: 'uses', verb: 'uses' },
  applies: { label: 'applies', verb: 'applies' },
  part_of: { label: 'part of', verb: 'is part of' },
  alternative_to: { label: 'alternative to', dash: [4, 4], verb: 'is an alternative to' },
  related: { label: 'related', verb: 'relates to' },
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(hex) // also takes mix()'s rgb() output
  if (m) return [+m[1], +m[2], +m[3]]
  const h = hex.replace('#', '')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}
export function mix(hex: string, into: string, t: number) {
  const a = hexToRgb(hex)
  const b = hexToRgb(into)
  const c = a.map((v, i) => Math.round(v * (1 - t) + b[i] * t))
  return `rgb(${c[0]},${c[1]},${c[2]})`
}
export const rgba = (hex: string, a: number) => {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r},${g},${b},${a})`
}

export function relTime(iso?: string | null) {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return '—'
  const s = (Date.now() - t) / 1000
  if (s < 45) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}
export function shortDate(iso?: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}
export function duration(s: number) {
  s = Math.round(s)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}
export function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Still up' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
