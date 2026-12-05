import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api'
import type { ModelFact, ProviderInfo, StatsData } from '@/lib/types'
import { fmtNum } from './SettingsDialog'

/* Advanced stats: one small bar chart per metric (small multiples), every chart listing the
 * providers in the same order (the order they are tried), one hue for every bar, names as text so
 * identity never rests on colour. Resting on a provider highlights it in every chart and shows its
 * full sheet. "Table" shows every number. Published figures are dated; measured ones come from
 * this Mac's own usage log. */

const BAR = '#D7FF5E'
// a typical AI pass: about 3 requests of ~15k tokens in and ~4k out
const PASS_IN = 3 * 15_000, PASS_OUT = 3 * 4_000
const PAID = new Set(['openai', 'deepseek'])

interface Row {
  p: ProviderInfo
  models: string[]
  facts: ModelFact[]
  main: ModelFact
  trains: boolean | null
  trainsNote: string
  freeSummary: string
}

type Metric = {
  id: string
  title: string
  hint: string
  better: 'high' | 'low'
  value: (r: Row) => number | null
  label: (r: Row, v: number | null) => string
  measured?: boolean
}

const maxOf = (xs: (number | null | undefined)[]) => Math.max(0, ...xs.filter((x): x is number => typeof x === 'number'))
const anyTrue = (r: Row, k: keyof ModelFact) => (r.facts.some((f) => f[k] === true) ? true : r.facts.every((f) => f[k] === false) ? false : null)
const passCost = (f: ModelFact) => (f.price_in != null && f.price_out != null ? (PASS_IN * f.price_in + PASS_OUT * f.price_out) / 1e6 : null)
const freeTier = (r: Row) => !PAID.has(r.p.id)

const METRICS: Metric[] = [
  { id: 'quality', title: 'Quality', hint: 'Artificial Analysis Intelligence Index v5 (best model in use). Higher is better.', better: 'high',
    value: (r) => maxOf(r.facts.map((f) => f.quality)) || null, label: (_, v) => (v == null ? 'not rated' : String(v)) },
  { id: 'speed', title: 'Speed', hint: 'Output tokens per second for the text model. ~ marks a provider claim or single snapshot.', better: 'high',
    value: (r) => r.main.speed ?? null, label: (r, v) => (v == null ? 'not measured' : `${r.main.speed_est ? '~' : ''}${fmtNum(v)} tok/s`) },
  { id: 'free', title: 'Free requests a day', hint: 'Daily request cap of the free tier for the text model. Higher means more saves before it pauses.', better: 'high',
    value: (r) => (freeTier(r) ? r.main.rpd ?? null : null),
    label: (r, v) => (!freeTier(r) ? 'paid only' : v != null ? fmtNum(v) : r.main.rpm ? `no daily cap · ~${r.main.rpm}/min` : 'unknown') },
  { id: 'cost', title: 'Price per save, if paid', hint: 'About 3 requests of 15k tokens in and 4k out at list price. Free tiers cost nothing until their cap. Lower is better.', better: 'low',
    value: (r) => passCost(r.main), label: (r, v) => (v == null ? (r.p.id === 'nvidia' ? 'trial, unpriced' : 'no price') : `$${v.toFixed(v < 0.01 ? 4 : 3)}${freeTier(r) ? ' · free tier first' : ''}`) },
  { id: 'context', title: 'Context window', hint: 'Most tokens one request can hold. Higher fits longer transcripts and more frames.', better: 'high',
    value: (r) => maxOf(r.facts.map((f) => f.context)) || null, label: (_, v) => (v == null ? '—' : `${fmtNum(v)} tokens`) },
  { id: 'success', title: 'Your success rate', hint: 'Share of requests that succeeded on this Mac over the last 7 days.', better: 'high', measured: true,
    value: (r) => (r.p.usage.measured?.requests_7d ? Math.round((r.p.usage.measured.success_7d ?? 0) * 100) : null),
    label: (r, v) => (v == null ? 'no requests yet' : `${v}% of ${r.p.usage.measured.requests_7d}`) },
  { id: 'latency', title: 'Your reply time', hint: 'Median time for a successful reply on this Mac over the last 7 days. Lower is better.', better: 'low', measured: true,
    value: (r) => (r.p.usage.measured?.latency_ms_p50 ? r.p.usage.measured.latency_ms_p50 / 1000 : null),
    label: (r, v) => (v == null ? 'no data yet' : `${v.toFixed(1)} s · ${r.p.usage.measured.latency_n} replies`) },
]

const CAPS: { id: string; label: string; get: (r: Row) => boolean | null }[] = [
  { id: 'video', label: 'Watches video', get: (r) => anyTrue(r, 'video') },
  { id: 'vision', label: 'Reads frames', get: (r) => anyTrue(r, 'vision') },
  { id: 'json', label: 'Structured JSON', get: (r) => anyTrue(r, 'json') },
  { id: 'search', label: 'Web search', get: (r) => anyTrue(r, 'search') },
  { id: 'free', label: 'Free tier', get: (r) => freeTier(r) },
  { id: 'private', label: 'Free data not trained on', get: (r) => (r.trains == null ? null : !r.trains) },
]

/** Free providers first, ranked by quality, headroom, speed and how reliable they have been here
 *  (Gemini gets a bonus: it is the only one that watches the video itself); paid ones last, cheapest
 *  first; providers without a key keep their place at the end. */
function suggestOrder(rows: Row[]) {
  const keyed = rows.filter((r) => r.p.set)
  const qMax = maxOf(keyed.map((r) => METRICS[0].value(r))) || 1
  const sMax = maxOf(keyed.map((r) => r.main.speed)) || 1
  const score = (r: Row) => {
    const q = (METRICS[0].value(r) ?? qMax * 0.3) / qMax
    const rpd = r.main.rpd
    const h = rpd ? Math.min(1, Math.log10(rpd) / 3) : r.main.rpm ? 0.6 : 0.3
    const s = (r.main.speed ?? sMax * 0.3) / sMax
    const m = r.p.usage.measured
    const rel = m?.requests_7d >= 5 ? m.success_7d ?? 0.75 : 0.75
    return 0.35 * q + 0.25 * h + 0.15 * s + 0.25 * rel + (anyTrue(r, 'video') ? 0.25 : 0)
  }
  const free = keyed.filter(freeTier).sort((a, b) => score(b) - score(a))
  const paid = keyed.filter((r) => !freeTier(r)).sort((a, b) => (passCost(a.main) ?? 9) - (passCost(b.main) ?? 9))
  return [...free, ...paid, ...rows.filter((r) => !r.p.set)].map((r) => r.p.id)
}

export function AdvancedStats({ onApplyOrder }: { onApplyOrder: (order: string[]) => Promise<unknown> }) {
  const [data, setData] = useState<StatsData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [hot, setHot] = useState<string | null>(null)
  const [table, setTable] = useState(false)
  const [applying, setApplying] = useState(false)

  const load = () => api.stats().then((d) => { setData(d); setErr(null) }).catch((e) => setErr(String(e.message || e)))
  useEffect(() => { void load() }, [])

  const rows: Row[] = useMemo(() => {
    if (!data) return []
    return data.settings.provider_list.map((p) => {
      const pf = data.facts.providers[p.id]
      const known = Object.keys(pf?.models ?? {})
      const models = [...new Set([p.models.vision, p.models.text].filter(Boolean) as string[])]
      const use = models.length ? models : known.filter((m) => !pf?.models[m]?.retired).slice(0, 1)
      const facts = use.map((m) => pf?.models[m] ?? {})
      const main = pf?.models[p.models.text ?? ''] ?? facts[facts.length - 1] ?? {}
      return { p, models: use, facts, main, trains: pf?.trains_on_free ?? null, trainsNote: pf?.trains_note ?? '', freeSummary: pf?.free_summary ?? p.free }
    })
  }, [data])

  if (err) return <p className="py-8 text-center text-[13px] opacity-60">Couldn't load stats ({err}). <button className="underline" onClick={() => void load()}>Retry</button></p>
  if (!data) return <div className="grid gap-3 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-40 animate-pulse rounded-2xl bg-current/5" />)}</div>

  const current = data.settings.order
  const suggested = suggestOrder(rows)
  const same = suggested.every((id, i) => id === current[i])
  const byId = Object.fromEntries(rows.map((r) => [r.p.id, r]))
  const keyed = rows.filter((r) => r.p.set)
  const best = (m: Metric, pool = keyed) => {
    const vals = pool.map((r) => ({ r, v: m.value(r) })).filter((x) => x.v != null) as { r: Row; v: number }[]
    if (!vals.length) return null
    return vals.sort((a, b) => (m.better === 'high' ? b.v - a.v : a.v - b.v))[0]
  }
  const picks = [
    { title: 'Watches the video', r: keyed.find((r) => anyTrue(r, 'video')), why: 'Sees motion and hears audio, not just frames' },
    { title: 'Most free headroom', r: best(METRICS[2])?.r, why: best(METRICS[2]) ? `${fmtNum(best(METRICS[2])!.v)} free requests a day` : '' },
    { title: 'Fastest', r: best(METRICS[1])?.r, why: best(METRICS[1]) ? METRICS[1].label(best(METRICS[1])!.r, best(METRICS[1])!.v) : '' },
    { title: 'Highest quality', r: best(METRICS[0])?.r, why: best(METRICS[0]) ? `Index ${best(METRICS[0])!.v} (AA v5)` : '' },
    (() => {
      const b = best(METRICS[5], keyed.filter((r) => r.p.usage.measured?.requests_7d >= 5))
      return { title: 'Most reliable for you', r: b?.r, why: b ? `${b.v}% of ${b.r.p.usage.measured.requests_7d} requests succeeded (7 days)` : '' }
    })(),
  ].filter((x) => x.r)

  const hotRow = hot ? byId[hot] : null

  return (
    <div className="flex flex-col gap-4 pb-2" onPointerLeave={() => setHot(null)}>
      {/* recommendation */}
      <section className="rounded-2xl border border-current/10 bg-current/[0.035] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[12px] font-semibold tracking-wide uppercase opacity-60">Suggested order</h3>
          <span className="text-[11.5px] opacity-50">free tiers first, by quality, headroom, speed and your success rate; paid last, cheapest first</span>
          <button type="button" disabled={same || applying}
            onClick={async () => { setApplying(true); await onApplyOrder(suggested); await load(); setApplying(false) }}
            className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-full bg-[#D7FF5E] px-3.5 text-[12px] font-semibold text-black transition-opacity disabled:opacity-35">
            {same ? <><HugeiconsIcon icon={Tick02Icon} size={14} /> In use</> : applying ? 'Applying…' : 'Use this order'}
          </button>
        </div>
        <ol className="mt-3 flex flex-wrap items-center gap-1.5">
          {suggested.map((id, i) => {
            const r = byId[id]
            const moved = current.indexOf(id) !== i
            return (
              <li key={id} onPointerEnter={() => setHot(id)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] transition-opacity ${r.p.set ? '' : 'opacity-40'} ${hot && hot !== id ? 'opacity-45' : ''} ${moved && !same ? 'border-[#D7FF5E]/40' : 'border-current/10'}`}>
                <span className="font-mono text-[10.5px] opacity-55">{i + 1}</span>{r.p.label}
                {!r.p.set ? <span className="text-[10.5px] opacity-60">no key</span> : null}
              </li>
            )
          })}
        </ol>
        {picks.length ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {picks.map((x) => (
              <div key={x.title} onPointerEnter={() => setHot(x.r!.p.id)} className="rounded-xl bg-current/[0.05] px-3 py-2">
                <div className="text-[10.5px] font-medium tracking-wide uppercase opacity-50">{x.title}</div>
                <div className="mt-0.5 text-[13.5px] font-semibold">{x.r!.p.label}</div>
                <div className="text-[11px] leading-snug opacity-55">{x.why}</div>
              </div>
            ))}
          </div>
        ) : null}
      </section>

      <div className="flex items-center gap-2">
        <h3 className="text-[12px] font-semibold tracking-wide uppercase opacity-60">Compare</h3>
        <span className="text-[11.5px] opacity-50">rest on a provider to see its full sheet</span>
        <div role="tablist" aria-label="View" className="ml-auto flex gap-0.5 rounded-full bg-current/[0.06] p-0.5 text-[11.5px]">
          {(['Charts', 'Table'] as const).map((v) => (
            <button key={v} role="tab" type="button" aria-selected={(v === 'Table') === table} onClick={() => setTable(v === 'Table')}
              className={`h-6 rounded-full px-2.5 font-medium ${(v === 'Table') === table ? 'bg-current/12' : 'opacity-55 hover:opacity-90'}`}>{v}</button>
          ))}
        </div>
      </div>

      {table ? <FactTable rows={rows} /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {METRICS.map((m) => <MetricCard key={m.id} m={m} rows={rows} hot={hot} setHot={setHot} best={best(m)?.r.p.id ?? null} />)}
            <ProviderSheet r={hotRow} />
          </div>
          <CapMatrix rows={rows} hot={hot} setHot={setHot} />
        </>
      )}

      <footer className="flex flex-col gap-1 border-t border-current/10 pt-3 text-[11px] leading-relaxed opacity-55">
        <span>Published figures checked {new Date(data.facts.as_of).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}. {data.facts.note}</span>
        <span className="flex flex-wrap gap-x-3 gap-y-0.5">
          {Object.entries(data.facts.sources).map(([k, u]) => (
            <a key={k} href={u} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:opacity-100">{k}<HugeiconsIcon icon={ArrowUpRight01Icon} size={10} /></a>
          ))}
        </span>
      </footer>
    </div>
  )
}

function MetricCard({ m, rows, hot, setHot, best }: { m: Metric; rows: Row[]; hot: string | null; setHot: (id: string | null) => void; best: string | null }) {
  const vals = rows.map((r) => m.value(r))
  const max = maxOf(vals) || 1
  return (
    <section className="rounded-2xl border border-current/10 bg-current/[0.035] p-3.5" aria-label={m.title}>
      <header className="mb-2.5 flex items-baseline gap-2">
        <h4 className="text-[13px] font-semibold">{m.title}</h4>
        {m.measured ? <span className="rounded bg-current/8 px-1 text-[9.5px] font-medium tracking-wide uppercase opacity-55">this Mac</span> : null}
        <span className="ml-auto text-[10.5px] opacity-45">{m.better === 'high' ? 'higher is better' : 'lower is better'}</span>
      </header>
      <ul className="flex flex-col gap-1.5">
        {rows.map((r, i) => {
          const v = vals[i]
          const dim = hot && hot !== r.p.id
          return (
            <li key={r.p.id} onPointerEnter={() => setHot(r.p.id)} title={m.hint}
              className={`grid grid-cols-[78px_1fr] items-center gap-2 rounded-md py-0.5 transition-opacity duration-150 ${dim ? 'opacity-35' : ''} ${r.p.set ? '' : 'opacity-50'}`}>
              <span className="truncate text-[11.5px]">{r.p.label.replace('Google ', '').replace(' NIM', '')}</span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-2 text-[10.5px] tabular-nums">
                  <span className="truncate opacity-75">{m.label(r, v)}</span>
                  {best === r.p.id ? <span className="shrink-0 font-semibold opacity-80">best</span> : null}
                </span>
                <span className="h-[5px] overflow-hidden rounded-full bg-current/[0.07]">
                  {v != null ? <span className="block h-full rounded-full transition-[width] duration-700 ease-out"
                    style={{ width: `max(${(v / max) * 100}%, 4px)`, background: BAR, opacity: hot === r.p.id ? 1 : 0.7 }} /> : null}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      <p className="mt-2 text-[10.5px] leading-snug opacity-45">{m.hint}</p>
    </section>
  )
}

/** The full sheet for the provider under the pointer (fills the last grid cell). */
function ProviderSheet({ r }: { r: Row | null }) {
  if (!r) {
    return (
      <section className="grid place-items-center rounded-2xl border border-dashed border-current/12 p-4 text-center text-[11.5px] opacity-50">
        Rest on any provider to see its models, limits, price and data policy here.
      </section>
    )
  }
  const f = r.main
  const line = (k: string, v: string | null | undefined) => (!v ? null : v.length > 42
    ? <div className="flex flex-col"><span className="opacity-50">{k}</span><span className="leading-snug">{v}</span></div>
    : <div className="flex justify-between gap-3"><span className="opacity-50">{k}</span><span className="text-right tabular-nums">{v}</span></div>)
  return (
    <section className="flex flex-col gap-1.5 rounded-2xl border border-[#D7FF5E]/25 bg-current/[0.05] p-3.5 text-[11.5px]">
      <div className="text-[13px] font-semibold">{r.p.label}</div>
      <div className="flex flex-wrap gap-1">{r.models.map((m) => <code key={m} className="rounded bg-current/8 px-1.5 font-mono text-[10.5px]">{m}</code>)}</div>
      {line('Free tier', r.freeSummary)}
      {line('Limits', [f.rpm ? `${f.rpm}/min` : '', f.rpd ? `${fmtNum(f.rpd)}/day` : '', f.tpd ? `${fmtNum(f.tpd)} tokens/day` : ''].filter(Boolean).join(' · ') || null)}
      {line('Price per 1M', f.price_in != null ? `$${f.price_in} in · $${f.price_out} out` : null)}
      {line('First token', f.ttft ? `${f.ttft} s` : null)}
      {line('Max output', f.max_output ? `${fmtNum(f.max_output)} tokens` : null)}
      {f.price_note ? <div className="opacity-55">{f.price_note}</div> : null}
      {f.search_note ? <div className="opacity-55">{f.search_note}</div> : null}
      <div className="opacity-55">{r.trainsNote}</div>
    </section>
  )
}

function Mark({ v }: { v: boolean | null }) {
  if (v === true) return <span className="inline-flex items-center gap-1"><HugeiconsIcon icon={Tick02Icon} size={13} /><span className="sr-only">yes</span></span>
  if (v === false) return <span className="opacity-35" aria-label="no">—</span>
  return <span className="opacity-45" aria-label="unknown">?</span>
}

function CapMatrix({ rows, hot, setHot }: { rows: Row[]; hot: string | null; setHot: (id: string | null) => void }) {
  return (
    <section className="overflow-x-auto rounded-2xl border border-current/10 bg-current/[0.035] p-3.5">
      <h4 className="mb-2 text-[13px] font-semibold">What each can do <span className="text-[10.5px] font-normal opacity-45">✓ yes · — no · ? unclear</span></h4>
      <table className="w-full text-[11.5px]">
        <thead>
          <tr className="text-left opacity-55">
            <th className="py-1 pr-2 font-medium">Provider</th>
            {CAPS.map((c) => <th key={c.id} className="px-2 py-1 text-center font-medium">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.p.id} onPointerEnter={() => setHot(r.p.id)} className={`border-t border-current/[0.06] transition-opacity ${hot && hot !== r.p.id ? 'opacity-35' : ''}`}>
              <td className="py-1.5 pr-2 font-medium">{r.p.label}</td>
              {CAPS.map((c) => <td key={c.id} className="px-2 py-1.5 text-center"><Mark v={c.get(r)} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

function FactTable({ rows }: { rows: Row[] }) {
  return (
    <div className="overflow-x-auto rounded-2xl border border-current/10">
      <table className="w-full text-[11.5px] tabular-nums">
        <thead className="bg-current/[0.04] text-left">
          <tr>
            <th className="px-3 py-2 font-medium">Provider · model</th>
            {METRICS.map((m) => <th key={m.id} className="px-3 py-2 font-medium" title={m.hint}>{m.title}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.p.id} className="border-t border-current/[0.06] align-top">
              <td className="px-3 py-2"><div className="font-medium">{r.p.label}</div><div className="font-mono text-[10.5px] opacity-55">{r.models.join(', ')}</div></td>
              {METRICS.map((m) => <td key={m.id} className="px-3 py-2">{m.label(r, m.value(r))}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
