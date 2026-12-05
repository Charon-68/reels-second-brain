export type NodeType = 'concept' | 'tool' | 'technique' | 'idea'
export type NodeState = 'new' | 'opened' | 'watched'

export interface ScoreParts {
  value: number
  hype: number
  interest: number
  connectivity: number
}

export interface GraphNode {
  id: string
  type: NodeType
  path: string
  excerpt: string
  reels: string[]
  reel: string | null
  added: string
  state: NodeState
  opens: number
  views: number
  watch_seconds: number
  first_opened?: string | null
  last_opened?: string | null
  watched_at?: string | null
  degree: number
  score: number
  score_parts: ScoreParts
  hype_sources: { stars?: number; repo?: string; hn_points?: number; hn_top?: { title: string; points: number; id: string } }
  similar: { id: string; score: number }[]
  interest_match: number
  review?: string | null
  generated_by?: string | null
  /** the owner's own remark (frontmatter `remark:`) */
  remark?: string | null
}

export type RelationKind = 'implements' | 'enables' | 'uses' | 'applies' | 'part_of' | 'alternative_to' | 'related'

export interface GraphEdge {
  source: string
  target: string
  kind: RelationKind
  directed: boolean
  explicit: boolean
  label: string
  weight: number
  similarity: number
  shared_reels: number
}

export interface ReelInfo {
  code: string
  title: string
  status: string
  saved_at: string
  creator: string
  priority: number | null
  url: string
  duration_s: number
  has_preview: boolean
  /** Reels play from Instagram's CDN via /media/stream/<code> (nothing stored locally) */
  stream?: boolean
  poster: string | null
  kind?: 'reel' | 'post'
  slides?: string[]
  review?: string | null
  generated_by?: string | null
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
  reels: Record<string, ReelInfo>
  relations: Record<RelationKind, { label: string; directed: boolean }>
  generated_at: string
}

export interface NotePayload {
  id: string
  type: NodeType
  path: string
  frontmatter: Record<string, unknown>
  markdown: string
}

export type Stage = 'live' | 'waiting' | 'review' | 'done' | 'failed' | 'removed'

export interface QueueRow {
  code: string
  stage: Stage
  step?: string | null
  step_label?: string
  worker?: string | null
  note?: string | null
  title?: string
  creator?: string
  saved_at?: string
  queued_at?: string
  poster?: string | null
  priority?: number | null
  error?: string | null
  ai?: string | null
  ai_step?: string | null
  ai_error?: string | null
  review?: string | null
  generated_by?: string | null
  has_preview?: boolean
  url?: string
  attempts?: number
  kind?: 'reel' | 'post' | null
}

export interface FlagAction { label: string; action: string }
export interface Flag {
  id: string
  level: 'error' | 'warn' | 'info'
  title: string
  detail: string
  actions: FlagAction[]
  target?: { code?: string; url?: string; id?: string } | null
}

export interface HomeData {
  queue: QueueRow[]
  flags: Flag[]
  stats: {
    nodes: number
    edges: number
    by_type: Record<NodeType, { total: number; opened: number; watched: number }>
    explored: number
    mastered: number
    opened: number
    watched: number
    next_up: { id: string; score: number; type: NodeType }[]
    recent: { id: string; at: string; type: NodeType }[]
  }
  unsave: { pending: { code: string; node?: string; requested_at: string; attempts: number; error?: string }[]; done: { code: string; done_at: string }[] }
  settings: Settings
  server: { started_at: string; version: string }
}

export interface ProviderUsageDay { requests: number; ok: number; failed: number; rate_limited: number; tokens_in: number; tokens_out: number; models: Record<string, number> }
export interface ProviderUsage {
  today: ProviderUsageDay
  week: { day: string; requests: number; ok: number; failed: number; tokens: number }[]
  last_ok_at: number | null
  last_model: string | null
  last_error: { at: number; status: number | null; model: string | null; message: string } | null
  last_429_at: number | null
  /** model -> when its used-up daily quota resets (epoch s) and the limit the provider named */
  exhausted: Record<string, { until: number; limit?: number | null; daily?: boolean }>
  /** model -> the provider's own x-ratelimit-* headers from the last reply */
  limits: Record<string, Partial<Record<'limit-requests' | 'remaining-requests' | 'reset-requests' | 'limit-tokens' | 'remaining-tokens' | 'reset-tokens', string>> & { at?: number }>
  catalog: { at: number | null; count: number; error: string | null }
  /** measured on this Mac over the last 7 days */
  measured: { requests_7d: number; ok_7d: number; success_7d: number | null; latency_ms_p50: number | null; latency_ms_p90: number | null; latency_n: number; tokens_per_request: number | null }
}
/** one model's share of its daily allowance today */
export interface UsageTube {
  model: string
  roles: ('vision' | 'text')[]
  used: number
  cap: number | null
  cap_source: 'reported' | 'published' | null
  rpm: number | null
  tokens: number
  tpd: number | null
  cost_today: number | null
  exhausted_until: number | null
  retired: boolean
}
export interface ProviderInfo {
  id: string
  label: string
  role: string
  free: string
  key_url: string
  usage_url: string | null
  set: boolean
  key_hint: string | null
  enabled: boolean
  vision: boolean
  video: boolean
  models: { vision: string | null; text: string | null }
  /** models picked in Settings (empty = automatic) */
  overrides: { vision?: string; text?: string }
  /** chat models in the provider's catalogue */
  choices: string[]
  tubes: UsageTube[]
  usage: ProviderUsage
}
export interface ModelFact {
  rpd?: number | null; rpm?: number | null; tpd?: number | null; tpm?: number | null
  rpd_note?: string; rpm_note?: string
  price_in?: number | null; price_out?: number | null; price_note?: string
  context?: number | null; max_output?: number | null
  speed?: number | null; speed_est?: boolean; ttft?: number | null
  quality?: number | null; quality_note?: string
  video?: boolean | null; vision?: boolean | null; json?: boolean | null; search?: boolean | null; search_note?: string
  retired?: boolean; retired_note?: string
}
export interface ProviderFacts { trains_on_free: boolean | null; trains_note: string; free_summary: string; models: Record<string, ModelFact> }
export interface StatsData {
  facts: { as_of: string; note: string; sources: Record<string, string>; providers: Record<string, ProviderFacts> }
  settings: Settings
}
export interface Settings {
  /** enabled providers with a key, in the order they are tried */
  providers: string[]
  order: string[]
  provider_list: ProviderInfo[]
  auto_process: boolean
  enrich_online: boolean
}
export interface StorageInfo {
  previews: { count: number; bytes: number }
  cache: { count: number; bytes: number }
  evidence: { count: number; bytes: number }
}
