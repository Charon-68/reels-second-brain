import { HugeiconsIcon } from '@hugeicons/react'
import { Search01Icon, Settings02Icon } from '@hugeicons/core-free-icons'
import { AnimatePresence, motion } from 'motion/react'
import { GlassButton, GlassTabs } from '@/components/liquid-glass'
import { ACCENT } from '@/lib/format'

export type View = 'map' | 'home' | 'library'

export function TopBar({ view, onView, live, liveLabel, flags, onSearch, onSettings }: {
  view: View; onView: (v: View) => void; live: number; liveLabel?: string; flags: number; onSearch: () => void; onSettings: () => void
}) {
  return (
    <header className="pointer-events-none absolute inset-x-0 top-0 z-40 flex h-[72px] items-center gap-3 px-5">
      {/* wordmark: the one lime dot is the brand and the "needs you" signal at once */}
      <div className="pointer-events-auto flex items-center gap-2.5 pr-4">
        <span className="relative grid size-7 place-items-center">
          <span className="absolute size-2.5 rounded-full" style={{ background: ACCENT, boxShadow: `0 0 14px ${ACCENT}` }} />
          <span className="absolute size-7 rounded-full border border-white/10" />
        </span>
        <span className="text-[15px] tracking-[-0.01em] text-ink"><span className="font-serif text-[19px] italic">Second</span> <span className="font-semibold">Brain</span></span>
      </div>

      <div className="pointer-events-auto absolute left-1/2 -translate-x-1/2">
        <GlassTabs aria-label="View" value={view} onValueChange={onView}
          options={[
            { value: 'map', label: 'Map' },
            { value: 'home', label: <span className="flex items-center gap-1.5">Home{flags ? <span className="size-1.5 rounded-full" style={{ background: ACCENT }} /> : null}</span> },
            { value: 'library', label: 'Library' },
          ]} />
      </div>

      <div className="pointer-events-auto ml-auto flex items-center gap-2">
        <AnimatePresence>
          {live ? (
            <motion.button onClick={() => onView('home')} initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 8 }}
              className="mr-1 flex h-8 items-center gap-2 rounded-full border border-line-strong bg-surface/80 px-3 text-caption text-ink-2 backdrop-blur-md">
              <span className="size-1.5 rounded-full" style={{ background: ACCENT, animation: 'breathe 1.2s ease-in-out infinite', boxShadow: `0 0 8px ${ACCENT}` }} />
              {liveLabel || `Processing ${live}`}
            </motion.button>
          ) : null}
        </AnimatePresence>
        <GlassButton aria-label="Search (⌘K)" className="w-10 !px-0" icon={<HugeiconsIcon icon={Search01Icon} />} onClick={onSearch} />
        <GlassButton aria-label="Settings" className="w-10 !px-0" icon={<HugeiconsIcon icon={Settings02Icon} />} onClick={onSettings} />
      </div>
    </header>
  )
}
