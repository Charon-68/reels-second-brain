import { HugeiconsIcon } from '@hugeicons/react'
import { AnalyticsUpIcon, ArrowDown01Icon, ArrowLeft01Icon, ArrowUp01Icon, ArrowUpRight01Icon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from '@/components/liquid-glass/glass-dialog'
import { toast } from '@/components/liquid-glass/glass-toast'
import { api } from '@/lib/api'
import type { ProviderInfo, Settings, StorageInfo, UsageTube } from '@/lib/types'
import { AdvancedStats } from './AdvancedStats'

export const GREEN = '#30D158', AMBER = '#FFB340', RED = '#FF6961'

export const fmtNum = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n))
const fmtBytes = (b: number) => (b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GB` : b >= 1 << 20 ? `${Math.round(b / (1 << 20))} MB` : `${Math.round(b / 1024)} KB`)
const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
export function ago(t: number | null | undefined) {
  if (!t) return 'never'
  const s = Date.now() / 1000 - t
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}
/** "When does it come back": today shows the time, later days the weekday too. */
function back(t: number) {
  const d = new Date(t * 1000)
  return d.toDateString() === new Date().toDateString() ? clock(t) : `${d.toLocaleDateString([], { weekday: 'short' })} ${clock(t)}`
}

type Status = { label: string; color: string; spent?: boolean }
export function status(p: ProviderInfo): Status {
  if (!p.set) return { label: 'No key', color: 'currentColor' }
  if (!p.enabled) return { label: 'Off', color: 'currentColor' }
  const inUse = [...new Set([p.models.vision, p.models.text].filter(Boolean) as string[])]
  const spent = inUse.filter((m) => p.usage.exhausted[m] || p.usage.exhausted['*'])
  if (inUse.length && spent.length === inUse.length) {
    const until = Math.min(...spent.map((m) => (p.usage.exhausted[m] ?? p.usage.exhausted['*']).until))
    return { label: `Quota used · back ${back(until)}`, color: AMBER, spent: true }
  }
  if (spent.length) return { label: `Partly limited`, color: AMBER }
  const err = p.usage.last_error
  if (err && (!p.usage.last_ok_at || err.at > p.usage.last_ok_at) && Date.now() / 1000 - err.at < 3600)
    return { label: err.status === 429 ? 'Rate-limited' : 'Error', color: err.status === 429 ? AMBER : RED }
  if (p.usage.catalog.error && !p.usage.last_ok_at) return { label: 'Key rejected?', color: RED }
  return { label: 'Ready', color: GREEN }
}

type Tab = 'providers' | 'processing' | 'storage'
const TABS: { id: Tab; label: string }[] = [{ id: 'providers', label: 'AI providers' }, { id: 'processing', label: 'Processing' }, { id: 'storage', label: 'Storage' }]
const EASE = [0.23, 1, 0.32, 1] as const

/** API keys stay on this Mac (~/.reels-brain/config.json, mode 600); the app only learns which
 *  are set and their last four characters. Every change here applies at once. */
export function SettingsDialog({ open, onOpenChange, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; onSaved: (s: Settings) => void }) {
  const [s, setS] = useState<Settings | null>(null)
  const [storage, setStorage] = useState<StorageInfo | null>(null)
  const [tab, setTab] = useState<Tab>('providers')
  const [stats, setStats] = useState(false)
  const saved = useRef(onSaved)
  saved.current = onSaved

  const refresh = useCallback(() => {
    api.settings().then(setS).catch(() => {})
    api.storage().then(setStorage).catch(() => {})
  }, [])
  useEffect(() => {
    if (!open) { setStats(false); return }
    refresh()
    const t = window.setInterval(() => { if (!document.hidden) refresh() }, 8000)
    return () => window.clearInterval(t)
  }, [open, refresh])

  const patch = async (p: Record<string, unknown>, ok?: string) => {
    try {
      const next = await api.saveSettings(p)
      setS(next)
      saved.current(next)
      if (ok) toast.success(ok)
      return next
    } catch (e) {
      toast.error('Not saved', { description: String((e as Error).message) })
      return null
    }
  }

  const move = (id: string, dir: -1 | 1) => {
    if (!s) return
    const order = [...s.order]
    const i = order.indexOf(id), j = i + dir
    if (i < 0 || j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    setS({ ...s, order, provider_list: order.map((o) => s.provider_list.find((p) => p.id === o)!) })
    void patch({ providers_order: order })
  }
  const toggle = (id: string, on: boolean) => {
    if (!s) return
    const off = new Set(s.provider_list.filter((p) => !p.enabled).map((p) => p.id))
    if (on) off.delete(id); else off.add(id)
    void patch({ providers_off: [...off] })
  }

  const active = s?.provider_list.filter((p) => p.set && p.enabled) ?? []

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange}>
      <GlassDialogContent className={`${stats ? 'w-[min(940px,calc(100vw-32px))]!' : 'w-[min(640px,calc(100vw-32px))]!'} !gap-3 transition-[width] duration-300`}>
        <div className="flex items-center gap-2">
          {stats ? (
            <button type="button" aria-label="Back to Settings" onClick={() => setStats(false)}
              className="-ml-1.5 grid size-8 place-items-center rounded-full hover:bg-current/10"><HugeiconsIcon icon={ArrowLeft01Icon} size={18} /></button>
          ) : null}
          <GlassDialogTitle>{stats ? 'Advanced stats' : 'Settings'}</GlassDialogTitle>
          {!stats ? (
            <button type="button" onClick={() => setStats(true)}
              className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full border border-current/12 bg-current/[0.05] px-3 text-[12.5px] font-medium transition-colors hover:bg-current/10">
              <HugeiconsIcon icon={AnalyticsUpIcon} size={15} /> Advanced stats
            </button>
          ) : null}
        </div>
        <GlassDialogDescription>
          {stats ? 'Compare the models each provider runs for you: published limits and benchmarks next to what this Mac measured.' : 'Changes apply at once. Keys never leave this Mac.'}
        </GlassDialogDescription>

        <AnimatePresence mode="wait" initial={false}>
          {stats ? (
            <motion.div key="stats" className="-mx-6 min-h-0 overflow-y-auto overscroll-contain px-6 pb-1 [scrollbar-width:thin]"
              initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.22, ease: EASE }}>
              <AdvancedStats onApplyOrder={(order) => patch({ providers_order: order }, 'Provider order updated')} />
            </motion.div>
          ) : (
            <motion.div key="settings" className="flex min-h-0 flex-col gap-3"
              initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.22, ease: EASE }}>
              <div role="tablist" aria-label="Settings sections" className="flex gap-1 self-start rounded-full bg-current/[0.06] p-1">
                {TABS.map((t) => (
                  <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
                    className={`relative h-7 rounded-full px-3.5 text-[12.5px] font-medium transition-opacity ${tab === t.id ? '' : 'opacity-55 hover:opacity-90'}`}>
                    {tab === t.id ? <motion.span layoutId="settings-tab" className="absolute inset-0 rounded-full bg-current/12" transition={{ duration: 0.25, ease: EASE }} /> : null}
                    <span className="relative">{t.label}</span>
                  </button>
                ))}
              </div>

              <div className="-mx-6 min-h-0 overflow-y-auto overscroll-contain px-6 pb-1 [scrollbar-width:thin]">
                {tab === 'providers' ? (
                  <section className="flex flex-col gap-2.5">
                    {s ? <InUse list={s.provider_list} /> : null}
                    {s ? s.provider_list.map((p, i) => (
                      <ProviderRow key={p.id} p={p} rank={p.set && p.enabled ? active.indexOf(p) + 1 : 0}
                        first={i === 0} last={i === s.provider_list.length - 1}
                        onMove={(d) => move(p.id, d)} onToggle={(on) => toggle(p.id, on)}
                        onKey={(key) => patch({ [`${p.id}_key`]: key }, key ? `${p.label} key saved` : `${p.label} key removed`)}
                        onModel={(role, name) => patch({ models: { [p.id]: { [role]: name } } }, name ? `${p.label} will use ${name}` : `${p.label} picks its model automatically`)}
                        onTested={(np) => setS((cur) => cur && { ...cur, provider_list: cur.provider_list.map((x) => (x.id === np.id ? np : x)) })} />
                    )) : <div className="h-40 animate-pulse rounded-2xl bg-current/5" />}
                  </section>
                ) : tab === 'processing' ? (
                  <section className="flex flex-col gap-3 pt-1">
                    <Switch label="Process new saves automatically" description="Runs right after download and transcription."
                      checked={s?.auto_process ?? true} onChange={(v) => void patch({ auto_process: v })} color={GREEN} />
                    <Switch label="Market signals for scores" description="Reads GitHub stars and Hacker News points once a day."
                      checked={s?.enrich_online ?? true} onChange={(v) => void patch({ enrich_online: v })} color={GREEN} />
                  </section>
                ) : (
                  <StorageSection storage={storage} onChange={setStorage} />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <GlassDialogFooter>
          <GlassDialogClose variant="solid">Done</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  )
}

/** How many providers can take a request right now, as one segmented tube (one segment each, in order). */
function InUse({ list }: { list: ProviderInfo[] }) {
  const states = list.map((p) => {
    const st = status(p)
    return { p, kind: !p.set || !p.enabled ? 'off' : st.spent ? 'spent' : 'on' } as const
  })
  const on = states.filter((x) => x.kind === 'on').length
  const spent = states.filter((x) => x.kind === 'spent').length
  return (
    <div className="rounded-2xl border border-current/10 bg-current/[0.035] p-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[12px] font-semibold tracking-wide uppercase opacity-60">Providers in use</span>
        <span className="text-[11.5px] opacity-55">tried top to bottom · a spent quota is skipped until it resets</span>
      </div>
      <div className="relative mt-2 flex h-[22px] gap-[2px] overflow-hidden rounded-full" role="img"
        aria-label={`${on} of ${list.length} providers ready${spent ? `, ${spent} with today's quota used up` : ''}`}>
        {states.map(({ p, kind }) => (
          <span key={p.id} title={`${p.label}: ${status(p).label}`} className="h-full flex-1 transition-colors duration-300"
            style={{ background: kind === 'on' ? `${GREEN}cc` : kind === 'spent' ? `${AMBER}b3` : 'color-mix(in srgb, currentColor 8%, transparent)' }} />
        ))}
        <span className="pointer-events-none absolute inset-0 flex items-center justify-between px-3 font-mono text-[11px] font-semibold tabular-nums text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]">
          <span>{on} / {list.length} ready</span>
          {spent ? <span>{spent} waiting for reset</span> : null}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] opacity-55">
        <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: GREEN }} />ready</span>
        <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full" style={{ background: AMBER }} />quota used</span>
        <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full bg-current/25" />off or no key</span>
      </div>
    </div>
  )
}

/** A tube filled to how much of today's allowance a model has used, with the numbers inside it. */
export function Tube({ t }: { t: UsageTube }) {
  const now = Date.now() / 1000
  const spent = !!t.exhausted_until && t.exhausted_until > now
  const capped = !!t.cap
  const pct = spent ? 1 : capped ? Math.min(1, t.used / t.cap!) : 0
  const color = spent || pct >= 0.85 ? (spent ? AMBER : RED) : pct >= 0.6 ? AMBER : GREEN
  const left = spent ? `used up · back ${back(t.exhausted_until!)}`
    : capped ? `${fmtNum(t.used)} / ${fmtNum(t.cap!)} requests` : `${fmtNum(t.used)} today`
  const right = spent ? '100%'
    : capped ? `${Math.round(pct * 100)}%`
      : t.cost_today !== null ? `≈ $${t.cost_today.toFixed(t.cost_today < 0.1 ? 3 : 2)}` : t.rpm ? `no daily cap · ${t.rpm}/min` : 'no daily cap'
  const tip = [
    `${t.model} (${t.roles.join(' + ')})`,
    capped ? `Daily cap ${t.cap} requests (${t.cap_source === 'reported' ? 'reported by the provider' : 'published figure'})` : 'No published daily request cap',
    t.rpm ? `About ${t.rpm} requests a minute` : '',
    t.tokens ? `${fmtNum(t.tokens)} tokens today${t.tpd ? ` of ${fmtNum(t.tpd)} a day` : ''}` : '',
  ].filter(Boolean).join('\n')
  return (
    <div className="flex flex-col gap-1" title={tip}>
      <div className="flex items-center gap-1.5 text-[11px]">
        <code className="truncate font-mono opacity-75">{t.model}</code>
        {t.roles.map((r) => <span key={r} className="rounded bg-current/8 px-1 text-[9.5px] font-medium tracking-wide uppercase opacity-55">{r}</span>)}
        {t.retired ? <span className="text-[10.5px]" style={{ color: RED }}>retired</span> : null}
      </div>
      <div className="relative h-[18px] overflow-hidden rounded-full bg-current/[0.07]" role="meter" aria-valuemin={0} aria-valuemax={t.cap ?? 0} aria-valuenow={t.used} aria-label={`${t.model}: ${left}`}>
        {capped || spent ? (
          <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-700 ease-out"
            style={{ width: pct ? `max(${pct * 100}%, 10px)` : 0, background: `linear-gradient(90deg, ${color}99, ${color})`, boxShadow: `0 0 10px ${color}55` }} />
        ) : (
          <div className="absolute inset-0 opacity-40" style={{ background: 'repeating-linear-gradient(135deg, color-mix(in srgb, currentColor 10%, transparent) 0 6px, transparent 6px 12px)' }} />
        )}
        <div className="absolute inset-0 flex items-center justify-between px-2.5 font-mono text-[10.5px] font-medium tabular-nums [text-shadow:0_1px_2px_rgb(0_0_0/0.55)]">
          <span>{left}</span><span className="opacity-80">{right}</span>
        </div>
      </div>
    </div>
  )
}

const chip = 'inline-flex h-7 items-center gap-1 rounded-full px-3 text-[12px] font-medium transition-colors duration-150 disabled:opacity-40'
const quiet = `${chip} bg-current/8 hover:bg-current/14 active:bg-current/20`

function ProviderRow({ p, rank, first, last, onMove, onToggle, onKey, onModel, onTested }: {
  p: ProviderInfo; rank: number; first: boolean; last: boolean
  onMove: (d: -1 | 1) => void; onToggle: (on: boolean) => void
  onKey: (key: string) => Promise<Settings | null>; onModel: (role: 'vision' | 'text', name: string) => void
  onTested: (p: ProviderInfo) => void
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [details, setDetails] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (editing) input.current?.focus() }, [editing])

  const st = status(p)
  const u = p.usage
  const t = u.today
  const maxDay = Math.max(1, ...u.week.map((d) => d.requests))
  const lim = Object.entries(u.limits).find(([, l]) => l['remaining-requests'] !== undefined || l['remaining-tokens'] !== undefined)

  const test = async () => {
    setBusy('test')
    try {
      const r = await api.testProvider(p.id)
      onTested(r.provider)
      if (r.ok) toast.success(`${p.label} key works`, { description: `${r.models} models available. Checking it used none of your quota.` })
      else toast.error(`${p.label} rejected the key`, { description: r.error })
    } catch (e) {
      toast.error('Test failed', { description: String((e as Error).message) })
    } finally {
      setBusy(null)
    }
  }
  const save = async () => {
    const key = value.trim()
    if (!key) return
    setBusy('save')
    const next = await onKey(key)
    setBusy(null)
    if (next) {
      setEditing(false)
      setValue('')
      void test()
    }
  }

  return (
    <div className={`rounded-2xl border border-current/10 bg-current/[0.035] p-3.5 transition-opacity ${p.set && !p.enabled ? 'opacity-60' : ''}`}>
      <div className="flex items-start gap-3">
        <div className="flex flex-col items-center gap-0.5 pt-0.5">
          <button type="button" aria-label={`Move ${p.label} up`} disabled={first} onClick={() => onMove(-1)}
            className="grid size-5 place-items-center rounded-md opacity-60 hover:bg-current/10 hover:opacity-100 disabled:opacity-15">
            <HugeiconsIcon icon={ArrowUp01Icon} size={14} />
          </button>
          <span className="grid size-5 place-items-center text-[11px] font-semibold tabular-nums opacity-70">{rank || '–'}</span>
          <button type="button" aria-label={`Move ${p.label} down`} disabled={last} onClick={() => onMove(1)}
            className="grid size-5 place-items-center rounded-md opacity-60 hover:bg-current/10 hover:opacity-100 disabled:opacity-15">
            <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
          </button>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-semibold">{p.label}</span>
            <span className="flex gap-1">
              {p.video ? <Tag>Video</Tag> : null}
              {p.vision ? <Tag>Vision</Tag> : null}
              <Tag>Text</Tag>
            </span>
            <span className="ml-auto inline-flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: st.color }}>
              <span className="size-1.5 rounded-full" style={{ background: st.color, opacity: st.color === 'currentColor' ? 0.4 : 1 }} />
              <span style={{ opacity: st.color === 'currentColor' ? 0.5 : 1 }}>{st.label}</span>
            </span>
            {p.set ? <span title={p.enabled ? `Using ${p.label}` : `${p.label} is off`} className="inline-flex"><Switch size="sm" label="" checked={p.enabled} onChange={onToggle} color={GREEN} /></span> : null}
          </div>

          {p.set && p.tubes.length ? (
            <div className={`grid gap-2 ${p.tubes.length > 1 ? 'sm:grid-cols-2' : ''}`}>
              {p.tubes.map((tb) => <Tube key={tb.model} t={tb} />)}
            </div>
          ) : !p.set ? <p className="text-[12px] leading-snug opacity-55">{p.role}</p> : null}

          {editing ? (
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save() }}>
              <input ref={input} type="password" autoComplete="off" spellCheck={false} placeholder={`Paste your ${p.label} key`}
                value={value} onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); setValue('') } }}
                className="h-8 min-w-0 flex-1 rounded-xl bg-current/8 px-3 font-mono text-[12px] outline-none placeholder:font-sans placeholder:opacity-45 focus-visible:outline-2 focus-visible:outline-[#D7FF5E]" />
              <button type="submit" disabled={!value.trim() || busy !== null} className={`${chip} bg-[#D7FF5E] text-black hover:brightness-95`}>
                {busy === 'save' ? 'Saving…' : 'Save'}
              </button>
              <button type="button" className={quiet} onClick={() => { setEditing(false); setValue('') }}>Cancel</button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {p.set ? (
                <>
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-current/6 px-3 font-mono text-[11.5px] opacity-80">key {p.key_hint}</span>
                  <button type="button" className={quiet} onClick={() => setEditing(true)}>Edit</button>
                  <button type="button" className={quiet} disabled={busy !== null} onClick={() => void test()}>{busy === 'test' ? 'Testing…' : 'Test'}</button>
                  <button type="button" className={`${quiet} text-[#FF6961]`} onClick={() => { if (confirm(`Remove the ${p.label} key from this Mac?`)) void onKey('') }}>Remove</button>
                </>
              ) : (
                <>
                  <button type="button" className={quiet} onClick={() => setEditing(true)}>Add key</button>
                  <a href={p.key_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[12px] underline underline-offset-2 opacity-60 hover:opacity-100">
                    Get a key <HugeiconsIcon icon={ArrowUpRight01Icon} size={12} />
                  </a>
                </>
              )}
              {p.set ? (
                <span className="ml-auto flex h-7 items-end gap-[3px] pb-1" aria-label="Requests over the last 7 days">
                  {u.week.map((d) => (
                    <span key={d.day} title={`${d.day}: ${d.requests} requests, ${d.failed} failed`}
                      className="w-[4px] rounded-sm" style={{ height: `${Math.max(12, (d.requests / maxDay) * 100)}%`, background: d.requests ? (d.failed > d.ok ? AMBER : GREEN) : 'currentColor', opacity: d.requests ? 0.85 : 0.15 }} />
                  ))}
                </span>
              ) : null}
            </div>
          )}

          <button type="button" aria-expanded={details} className="self-start text-[11.5px] underline-offset-2 opacity-50 hover:underline hover:opacity-90" onClick={() => setDetails((d) => !d)}>
            {details ? 'Less' : p.set ? 'Details, models and free tier' : 'Free tier'}
          </button>
          <AnimatePresence initial={false}>
            {details ? (
              <motion.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: EASE }}>
                <div className="flex flex-col gap-2 rounded-xl bg-current/5 p-3 text-[11.5px] leading-relaxed">
                  {p.set ? <span className="opacity-70">{p.role}</span> : null}
                  <span className="opacity-75">{p.free}</span>
                  {p.set ? (
                    <>
                      <span className="tabular-nums opacity-70">
                        Today: <b className="font-semibold">{t.requests}</b> {t.requests === 1 ? 'request' : 'requests'}
                        {t.requests ? ` · ${t.ok} ok${t.rate_limited ? ` · ${t.rate_limited} limited` : ''}${t.failed - t.rate_limited > 0 ? ` · ${t.failed - t.rate_limited} failed` : ''}${t.tokens_in + t.tokens_out ? ` · ${fmtNum(t.tokens_in + t.tokens_out)} tokens` : ''}` : ''}
                        {` · last success ${ago(u.last_ok_at)}`}{u.last_model ? ` (${u.last_model})` : ''}
                      </span>
                      {lim ? (
                        <span className="opacity-60">This minute ({lim[0]}): {lim[1]['remaining-requests'] !== undefined ? `${fmtNum(+lim[1]['remaining-requests'])} of ${fmtNum(+(lim[1]['limit-requests'] ?? 0))} requests left${lim[1]['reset-requests'] ? `, resets in ${lim[1]['reset-requests']}` : ''}` : ''}
                          {lim[1]['remaining-tokens'] ? ` · ${fmtNum(+lim[1]['remaining-tokens'])} of ${fmtNum(+(lim[1]['limit-tokens'] ?? 0))} tokens left` : ''}</span>
                      ) : null}
                      {Object.entries(u.exhausted).map(([m, e]) => (
                        <span key={m} style={{ color: AMBER }}>{m}: daily quota{e.limit ? ` of ${fmtNum(e.limit)}` : ''} used up, back {back(e.until)}</span>
                      ))}
                      <div className="grid gap-1.5 pt-0.5 sm:grid-cols-2">
                        {p.vision ? <ModelPick label="Vision model" role="vision" p={p} onModel={onModel} /> : null}
                        <ModelPick label="Text model" role="text" p={p} onModel={onModel} />
                      </div>
                      {u.catalog.count ? <span className="opacity-50">{u.catalog.count} models in the catalogue (checked {ago(u.catalog.at)}). Automatic picks the newest preferred one.</span>
                        : <span className="opacity-50">Press Test to load this provider's model list.</span>}
                    </>
                  ) : null}
                  {u.last_error ? (
                    <span className="break-words opacity-60">Last error ({ago(u.last_error.at)}{u.last_error.status ? `, HTTP ${u.last_error.status}` : ''}): {u.last_error.message.slice(0, 200)}</span>
                  ) : null}
                  <span className="flex gap-3">
                    <a href={p.key_url} target="_blank" rel="noreferrer" className="underline underline-offset-2 opacity-70 hover:opacity-100">Keys ↗</a>
                    {p.usage_url ? <a href={p.usage_url} target="_blank" rel="noreferrer" className="underline underline-offset-2 opacity-70 hover:opacity-100">Usage on {p.label} ↗</a> : null}
                  </span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}

function ModelPick({ label, role, p, onModel }: { label: string; role: 'vision' | 'text'; p: ProviderInfo; onModel: (role: 'vision' | 'text', name: string) => void }) {
  const picked = p.overrides?.[role] ?? ''
  const options = [...new Set([...(picked ? [picked] : []), ...(p.models[role] ? [p.models[role]!] : []), ...p.choices])]
  return (
    <label className="flex flex-col gap-1">
      <span className="opacity-55">{label}</span>
      <select value={picked} onChange={(e) => onModel(role, e.target.value)}
        className="h-8 min-w-0 rounded-lg bg-current/8 px-2 font-mono text-[11.5px] outline-none focus-visible:outline-2 focus-visible:outline-[#D7FF5E]">
        <option value="">Automatic{p.models[role] && !picked ? ` · ${p.models[role]}` : ''}</option>
        {options.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
    </label>
  )
}

function Tag({ children }: { children: string }) {
  return <span className="rounded-md bg-current/8 px-1.5 py-px text-[10px] font-medium tracking-wide uppercase opacity-60">{children}</span>
}

function StorageSection({ storage, onChange }: { storage: StorageInfo | null; onChange: (s: StorageInfo) => void }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const del = async () => {
    setBusy(true)
    try {
      const r = await api.deletePreviews()
      onChange(r.storage)
      toast.success(`Deleted ${r.deleted} clips`, { description: `${fmtBytes(r.bytes)} freed. Reels now play from Instagram.` })
    } catch (e) {
      toast.error('Not deleted', { description: String((e as Error).message) })
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }
  return (
    <section className="flex flex-col gap-2.5 pt-1">
      <p className="text-[12px] leading-relaxed opacity-55">
        Reels play straight from Instagram when you open them, so no video is kept on this Mac. The AI pass watches a small
        temporary clip that is deleted as soon as its notes are written.
      </p>
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-[12.5px]">
        <span>Frames, transcripts, OCR <span className="opacity-50">(kept, they are the evidence)</span></span>
        <span className="tabular-nums opacity-70">{storage ? fmtBytes(storage.evidence.bytes) : '…'}</span>
        <span>Temporary clips waiting for an AI pass</span>
        <span className="tabular-nums opacity-70">{storage ? `${storage.cache.count} · ${fmtBytes(storage.cache.bytes)}` : '…'}</span>
        {storage && storage.previews.count ? (
          <>
            <span>Old preview clips in the vault</span>
            <span className="flex items-center gap-2 tabular-nums">
              <span className="opacity-70">{storage.previews.count} · {fmtBytes(storage.previews.bytes)}</span>
              {confirming ? (
                <>
                  <button type="button" disabled={busy} className={`${chip} bg-[#FF6961] text-black`} onClick={() => void del()}>{busy ? 'Deleting…' : 'Delete'}</button>
                  <button type="button" className={quiet} onClick={() => setConfirming(false)}>Keep</button>
                </>
              ) : (
                <button type="button" className={quiet} onClick={() => setConfirming(true)}>Delete…</button>
              )}
            </span>
            {confirming ? (
              <span className="col-span-2 text-[11.5px] opacity-60">
                Deletes {storage.previews.count} preview.mp4 files ({fmtBytes(storage.previews.bytes)}) from _evidence for good. Notes, frames and
                transcripts stay; those Reels then stream from Instagram, or show Instagram's own player if a Reel was taken down.
              </span>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  )
}
