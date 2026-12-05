import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, ArrowUpRight01Icon, PlayIcon, VolumeHighIcon, VolumeMute02Icon } from '@hugeicons/core-free-icons'
import { useEffect, useRef, useState } from 'react'
import { GlassButton } from '@/components/liquid-glass'
import { media, previewUrl, streamUrl } from '@/lib/api'
import type { ReelInfo } from '@/lib/types'

/** The source in the side panel: a Reel's preview clip, or a photo/carousel post's slides. */
export function ReelPlayer({ reel, onView }: { reel: ReelInfo; onView: (seconds: number) => void }) {
  if (reel.kind === 'post' && reel.slides?.length) return <PostViewer reel={reel} onView={onView} />
  return <VideoPlayer reel={reel} onView={onView} />
}

/** Photo and carousel posts: the slides side by side, swipe or use the arrows. Counts as a "view"
 *  once it has been open for 5 s. */
function PostViewer({ reel, onView }: { reel: ReelInfo; onView: (seconds: number) => void }) {
  const track = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(0)
  const slides = reel.slides ?? []

  useEffect(() => {
    setIndex(0)
    track.current?.scrollTo({ left: 0 })
    const opened = performance.now()
    return () => {
      const seconds = (performance.now() - opened) / 1000
      if (seconds >= 5) onView(Math.min(seconds, 600))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.code])

  const go = (i: number) => {
    const el = track.current
    if (!el) return
    const next = Math.max(0, Math.min(slides.length - 1, i))
    el.scrollTo({ left: next * el.clientWidth, behavior: 'smooth' })
  }

  return (
    <div className="group relative aspect-[4/5] w-full overflow-hidden rounded-[22px] bg-black shadow-[0_30px_80px_-20px_rgba(0,0,0,0.8)]"
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(index + 1) }
        if (e.key === 'ArrowLeft') { e.preventDefault(); go(index - 1) }
      }}
      tabIndex={0} aria-roledescription="carousel" aria-label={`Post ${reel.code}, ${slides.length} slides`}>
      <div ref={track}
        className="absolute inset-0 flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onScroll={(e) => {
          const el = e.currentTarget
          setIndex(Math.round(el.scrollLeft / Math.max(el.clientWidth, 1)))
        }}>
        {slides.map((src, i) => (
          <div key={src} className="relative h-full w-full shrink-0 snap-center" aria-label={`Slide ${i + 1}`}>
            <img src={media(src)} alt="" draggable={false} loading={i < 2 ? 'eager' : 'lazy'}
              className="absolute inset-0 h-full w-full select-none object-contain" />
          </div>
        ))}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/55 to-transparent" />
      {slides.length > 1 ? (
        <>
          <div className="absolute inset-y-0 left-2 flex items-center opacity-0 transition-opacity duration-200 group-hover:opacity-100">
            {index > 0 ? (
              <GlassButton size="sm" aria-label="Previous slide" className="w-8 !px-0"
                icon={<HugeiconsIcon icon={ArrowLeft01Icon} />} onClick={() => go(index - 1)} />
            ) : null}
          </div>
          <div className="absolute inset-y-0 right-2 flex items-center opacity-0 transition-opacity duration-200 group-hover:opacity-100">
            {index < slides.length - 1 ? (
              <GlassButton size="sm" aria-label="Next slide" className="w-8 !px-0"
                icon={<HugeiconsIcon icon={ArrowRight01Icon} />} onClick={() => go(index + 1)} />
            ) : null}
          </div>
        </>
      ) : null}
      <div className="absolute inset-x-3 bottom-3 flex items-center gap-2">
        <span className="rounded-full bg-black/45 px-2.5 py-1 text-[11px] font-medium tabular-nums text-white/90 backdrop-blur-md">
          {slides.length > 1 ? `${index + 1} / ${slides.length}` : 'Photo'}
        </span>
        <div className="flex flex-1 items-center justify-center gap-1.5">
          {slides.length > 1 && slides.length <= 20 ? slides.map((src, i) => (
            <button key={src} type="button" aria-label={`Go to slide ${i + 1}`} onClick={() => go(i)}
              className={`h-1.5 rounded-full transition-all duration-200 ${i === index ? 'w-4 bg-white' : 'w-1.5 bg-white/40 hover:bg-white/70'}`} />
          )) : null}
        </div>
        <GlassButton size="sm" asChild aria-label="Open on Instagram" className="w-8 !px-0">
          <a href={reel.url} target="_blank" rel="noreferrer"><HugeiconsIcon icon={ArrowUpRight01Icon} /></a>
        </GlassButton>
      </div>
    </div>
  )
}

/** Instagram's own player inside the panel: the fallback when a Reel cannot be streamed. */
function EmbedPlayer({ reel }: { reel: ReelInfo }) {
  return (
    <div className="relative aspect-[9/16] w-full overflow-hidden rounded-[22px] border border-line bg-black">
      <iframe title={`Instagram ${reel.kind === 'post' ? 'post' : 'reel'} ${reel.code}`}
        src={`https://www.instagram.com/${reel.kind === 'post' ? 'p' : 'reel'}/${reel.code}/embed/`}
        className="absolute inset-0 h-full w-full" allow="autoplay; encrypted-media" loading="lazy" />
    </div>
  )
}

/** Muted autoplay of the Reel, streamed from Instagram's CDN through /media/stream (the server
 *  redirects to the Reel's own signed link and refreshes it when it expires, so nothing is stored
 *  here). An old local preview clip plays if one is still on disk; Instagram's embed if neither works.
 *  Reports a "view" once it has played 5 s, and the seconds watched when it closes. */
function VideoPlayer({ reel, onView }: { reel: ReelInfo; onView: (seconds: number) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [muted, setMuted] = useState(true)
  const [progress, setProgress] = useState(0)
  const [paused, setPaused] = useState(false)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const watched = useRef({ seconds: 0, last: 0, counted: false })

  useEffect(() => {
    watched.current = { seconds: 0, last: 0, counted: false }
    setMuted(true)
    setPaused(false)
    setProgress(0)
    setFailed(false)
    setLoading(true)
    return () => {
      const w = watched.current
      if (w.seconds >= 5) onView(w.seconds)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.code])

  // M toggles sound while the panel is open (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'm' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      e.preventDefault()
      setMuted((m) => !m)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Stream from Instagram's CDN first (no copy on this Mac). An old local preview is only a
  // fallback when the stream fails, and the embed player is the last resort.
  const canStream = reel.stream !== false && reel.kind !== 'post'
  const [useLocal, setUseLocal] = useState(false)
  useEffect(() => setUseLocal(false), [reel.code])
  const src = canStream && !useLocal ? streamUrl(reel.code) : reel.has_preview ? previewUrl(reel.code) : null
  if (!src || failed) return <EmbedPlayer reel={reel} />

  const onTime = () => {
    const v = video.current!
    setProgress(v.duration ? v.currentTime / v.duration : 0)
    const w = watched.current
    const dt = v.currentTime - w.last
    if (dt > 0 && dt < 1.5) w.seconds += dt
    w.last = v.currentTime
  }

  return (
    <div className="group relative aspect-[9/16] w-full overflow-hidden rounded-[22px] bg-black shadow-[0_30px_80px_-20px_rgba(0,0,0,0.8)]">
      <video
        key={reel.code}
        ref={video}
        src={src}
        poster={media(reel.poster)}
        preload="auto"
        className="absolute inset-0 h-full w-full object-cover"
        autoPlay
        muted={muted}
        loop
        playsInline
        onTimeUpdate={onTime}
        onPlay={() => setPaused(false)}
        onPlaying={() => setLoading(false)}
        onWaiting={() => setLoading(true)}
        onError={() => (canStream && !useLocal && reel.has_preview ? setUseLocal(true) : setFailed(true))}
        onPause={() => setPaused(true)}
        onClick={() => {
          const v = video.current!
          if (v.paused) void v.play()
          else v.pause()
        }}
      />
      {/* soft vignette so the controls read on bright frames */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/55 to-transparent" />
      {loading && !paused ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="size-9 animate-spin rounded-full border-2 border-white/25 border-t-white/90" aria-label="Loading video" />
        </div>
      ) : null}
      {paused ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="grid size-14 place-items-center rounded-full bg-black/40 backdrop-blur-md">
            <HugeiconsIcon icon={PlayIcon} size={22} />
          </div>
        </div>
      ) : null}
      <div className="absolute inset-x-3 bottom-3 flex items-center gap-2">
        <GlassButton size="sm" aria-label={muted ? 'Unmute (M)' : 'Mute (M)'} title={muted ? 'Unmute (M)' : 'Mute (M)'} className="w-8 !px-0"
          icon={<HugeiconsIcon icon={muted ? VolumeMute02Icon : VolumeHighIcon} />}
          onClick={() => setMuted((m) => !m)} />
        <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/20">
          <div className="h-full rounded-full bg-white" style={{ width: `${progress * 100}%` }} />
        </div>
        <GlassButton size="sm" asChild aria-label="Open on Instagram" className="w-8 !px-0">
          <a href={reel.url} target="_blank" rel="noreferrer"><HugeiconsIcon icon={ArrowUpRight01Icon} /></a>
        </GlassButton>
      </div>
    </div>
  )
}
