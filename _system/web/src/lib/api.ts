import type { GraphData, HomeData, NotePayload, ProviderInfo, Settings, StatsData, StorageInfo } from './types'

declare const __DEV_TOKEN__: string

const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? ''
const TOKEN = meta('brain-token') || __DEV_TOKEN__
// The media key is derived from the token on the server (sha256("media:"+token)[:20]).
let MEDIA = meta('brain-media')

async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
export const ready: Promise<void> = MEDIA
  ? Promise.resolve()
  : sha256Hex('media:' + TOKEN).then((h) => void (MEDIA = h.slice(0, 20)))

async function call<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const headers: Record<string, string> = { 'X-Brain-Token': TOKEN }
  let body = init?.body
  if (init?.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(init.json)
  }
  const r = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers as object) }, body })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((data as { error?: string }).error || `HTTP ${r.status}`)
  return data as T
}

export const media = (rel: string | null | undefined) =>
  rel ? `/media/${rel.split('/').map(encodeURIComponent).join('/')}?k=${MEDIA}` : ''
export const previewUrl = (code: string) => media(`_evidence/${code}/preview.mp4`)
/** A redirect to the Reel's own Instagram CDN link: plays without any copy on this Mac. */
export const streamUrl = (code: string) => `/media/stream/${encodeURIComponent(code)}?k=${MEDIA}`

export const api = {
  graph: () => call<GraphData>('/api/graph'),
  home: () => call<HomeData>('/api/home'),
  note: (id: string) => call<NotePayload>(`/api/note?id=${encodeURIComponent(id)}`),
  event: (id: string, event: 'open' | 'view' | 'watched', extra: { value?: boolean; seconds?: number } = {}) =>
    call('/api/node/event', { method: 'POST', json: { id, event, ...extra } }),
  remark: (id: string, text: string) => call<{ ok: boolean; remark: string | null }>('/api/node/remark', { method: 'POST', json: { id, text } }),
  remove: (id: string, unsave: boolean) =>
    call<{ undo: string; reels_removed: string[]; unsave_queued: string[]; links_removed: number; shared_reels_kept: string[] }>(
      '/api/node/remove', { method: 'POST', json: { id, unsave } }),
  removeReel: (code: string) => call<{ undo: string; nodes_removed: string[]; unsave_queued: string[] }>('/api/reel/remove', { method: 'POST', json: { code, unsave: true } }),
  restore: (undo: string) => call<{ restored: string }>('/api/node/restore', { method: 'POST', json: { undo } }),
  retry: (code: string) => call<{ ok: boolean; need_media?: boolean }>('/api/retry', { method: 'POST', json: { code } }),
  process: (codes: string[]) => call<{ started: string[] }>('/api/process', { method: 'POST', json: { codes } }),
  review: (code: string) => call('/api/review', { method: 'POST', json: { code } }),
  dismiss: (id: string) => call('/api/flag/dismiss', { method: 'POST', json: { id } }),
  settings: () => call<Settings>('/api/settings'),
  saveSettings: (patch: Record<string, unknown>) => call<Settings>('/api/settings', { method: 'POST', json: patch }),
  testProvider: (id: string) => call<{ ok: boolean; models?: number; error?: string; provider: ProviderInfo }>('/api/provider/test', { method: 'POST', json: { id } }),
  warmStream: (code: string) => call('/api/stream/warm', { method: 'POST', json: { code } }),
  storage: () => call<StorageInfo>('/api/storage'),
  stats: () => call<StatsData>('/api/stats'),
  deletePreviews: () => call<{ deleted: number; bytes: number; storage: StorageInfo }>('/api/storage/delete-previews', { method: 'POST', json: {} }),
}

/** Inside Obsidian (the Brain Map pane) we ask the plugin to open notes; elsewhere, an obsidian:// link. */
export const inObsidian = new URLSearchParams(location.search).get('embed') === 'obsidian'
// "<Obsidian vault name>|<folder prefix>", injected by the server (the notes folder may sit inside a bigger vault)
const [VAULT_NAME, PREFIX] = (meta('brain-obsidian') || 'Obsidian Vault|Second Brain/').split('|')
export function revealInObsidian(path: string) {
  const file = `${PREFIX}${path}`.replace(/\.md$/, '')
  if (inObsidian && window.parent !== window) {
    window.parent.postMessage({ type: 'brain-map:open', path: `${PREFIX}${path}` }, '*')
    return
  }
  location.href = `obsidian://open?vault=${encodeURIComponent(VAULT_NAME)}&file=${encodeURIComponent(file)}`
}
