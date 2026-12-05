import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { GlassToaster, toast } from '@/components/liquid-glass/glass-toast'
import { SearchPalette } from '@/chrome/SearchPalette'
import { SettingsDialog } from '@/chrome/SettingsDialog'
import { TopBar, type View } from '@/chrome/TopBar'
import { PeekMenu } from '@/context/PeekMenu'
import { RemoveDialog } from '@/context/RemoveDialog'
import { HomeView, type ActionTarget } from '@/home/HomeView'
import { LibraryView } from '@/library/LibraryView'
import { MapView, type MapHandle } from '@/map/MapView'
import { StarTrail } from '@/map/StarTrail'
import { NotePanel, PANEL_W } from '@/panel/NotePanel'
import { api, revealInObsidian } from '@/lib/api'
import type { FlagAction, GraphNode } from '@/lib/types'
import { useBrain } from '@/lib/useBrain'

export default function App() {
  const { graph, home, error, loadGraph, loadHome, patchNode } = useBrain()
  const [view, setView] = useState<View>(() => (location.hash.slice(1) as View) || 'map')
  const [selected, setSelected] = useState<string | null>(null)
  const [peek, setPeek] = useState<{ id: string; x: number; y: number } | null>(null)
  const [removing, setRemoving] = useState<GraphNode | null>(null)
  const [search, setSearch] = useState(false)
  const [settings, setSettings] = useState(false)
  const map = useRef<MapHandle>(null)

  useEffect(() => { history.replaceState(null, '', `#${view}`) }, [view])
  const node = (id: string | null) => (id && graph ? graph.nodes.find((n) => n.id === id) ?? null : null)
  const sel = node(selected)
  const peekNode = peek ? node(peek.id) : null

  const open = useCallback((n: GraphNode) => {
    setPeek(null)
    setView('map')
    setSelected(n.id)
    requestAnimationFrame(() => map.current?.flyTo(n.id))
    if (n.state === 'new') {
      map.current?.ignite(n.id)
      patchNode(n.id, { state: 'opened', opens: n.opens + 1 })
    } else patchNode(n.id, { opens: n.opens + 1 })
    api.event(n.id, 'open').catch(() => {})
  }, [patchNode])
  const openId = useCallback((id: string) => { const n = node(id); if (n) open(n) }, [graph, open]) // eslint-disable-line react-hooks/exhaustive-deps

  // Deep link: /?node=<id> opens that node once the graph has loaded (used by "Open in browser").
  const deepLinked = useRef(false)
  useEffect(() => {
    if (!graph || deepLinked.current) return
    deepLinked.current = true
    const id = new URLSearchParams(location.search).get('node')
    if (id) openId(id)
  }, [graph, openId])

  const setWatched = useCallback(async (id: string, value: boolean) => {
    patchNode(id, { state: value ? 'watched' : 'opened' })
    try {
      await api.event(id, 'watched', { value })
      void loadGraph()
    } catch (e) {
      toast.error('Could not save', { description: String((e as Error).message) })
    }
  }, [patchNode, loadGraph])

  const saveRemark = useCallback(async (id: string, text: string) => {
    try {
      const r = await api.remark(id, text)
      patchNode(id, { remark: r.remark })
      toast.success(r.remark ? 'Remark saved' : 'Remark removed', { description: id })
      return true
    } catch (e) {
      toast.error('Remark not saved', { description: String((e as Error).message) })
      return false
    }
  }, [patchNode])

  const remove = useCallback(async (n: GraphNode, unsave: boolean) => {
    try {
      const res = await api.remove(n.id, unsave)
      if (selected === n.id) setSelected(null)
      await loadGraph()
      void loadHome()
      // nudge the extension (its content script on this page) to unsave now if Brave is open
      if (res.unsave_queued.length) window.postMessage({ type: 'brain-map:unsave-now' }, location.origin)
      toast(`Removed “${n.id}”`, {
        description: res.unsave_queued.length ? `Reel ${res.unsave_queued.join(', ')} will be unsaved on Instagram.` : `${res.links_removed} links turned into plain text.`,
        action: { label: 'Undo', onAction: async () => { await api.restore(res.undo); await loadGraph(); void loadHome(); toast.success(`Restored “${n.id}”`) } },
        duration: 9000,
      })
    } catch (e) {
      toast.error('Remove failed', { description: String((e as Error).message) })
    }
  }, [selected, loadGraph, loadHome])

  const homeAction = useCallback(async (a: FlagAction | { action: string }, t?: ActionTarget) => {
    const code = t?.code
    try {
      switch (a.action) {
        case 'retry': if (code) {
          const r = await api.retry(code)
          // photo posts are read by the extension in a background tab: nudge it now
          if (r.need_media) window.postMessage({ type: 'brain-map:unsave-now' }, location.origin)
          toast(r.need_media ? 'Asked Brave to read the post' : 'Queued again', { description: code })
        } break
        case 'remove_reel': if (code) {
          const r = await api.removeReel(code)
          await loadGraph()
          if (r.unsave_queued.length) window.postMessage({ type: 'brain-map:unsave-now' }, location.origin)
          const what = r.nodes_removed.length ? `${r.nodes_removed.length} idea${r.nodes_removed.length === 1 ? '' : 's'} removed from the map. ` : ''
          toast(`Removed ${code}`, {
            description: `${what}${r.unsave_queued.length ? 'It will be unsaved on Instagram.' : ''}`,
            action: { label: 'Undo', onAction: async () => { await api.restore(r.undo); await loadGraph(); void loadHome(); toast.success(`Restored ${code}`) } },
            duration: 9000,
          })
        } break
        case 'process': if (code) { const r = await api.process([code]); toast(r.started.length ? 'AI pass started' : 'Nothing to start', { description: r.started.length ? code : 'Check the keys in Settings.' }) } break
        case 'process_all': {
          const codes = (home?.queue ?? []).filter((r) => r.stage === 'waiting').map((r) => r.code)
          const r = await api.process(codes)
          toast(`Started ${r.started.length} of ${codes.length}`)
          break
        }
        case 'reviewed': if (code) { await api.review(code); toast.success('Marked reviewed') } break
        case 'dismiss': if (t?.flagId) await api.dismiss(t.flagId); break
        case 'open_url': if (t?.url) window.open(t.url, '_blank', 'noopener'); break
        case 'open_node': if (t?.id) openId(t.id); break
        default: break
      }
    } catch (e) {
      toast.error('Action failed', { description: String((e as Error).message) })
    }
    await loadHome()
  }, [home, loadHome, loadGraph, openId])

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearch(true) }
      if (e.key === 'Escape' && !peek && !search && !settings && !removing) setSelected(null)
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && e.target.isContentEditable)
      if (!e.metaKey && !e.ctrlKey && !typing) {
        if (e.key === '1' || e.key.toLowerCase() === 'g') setView('map')
        if (e.key === '2') setView('home')
        if (e.key === '3') setView('library')
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [peek, search, settings, removing])

  const liveRows = home?.queue.filter((r) => r.stage === 'live') ?? []
  const panelOpen = view === 'map' && !!sel

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      <MapView ref={map} graph={graph} selected={selected} insetRight={panelOpen ? Math.min(PANEL_W + 24, innerWidth) : 0}
        dimmed={view !== 'map'} onOpen={open} onPeek={(n, x, y) => setPeek({ id: n.id, x, y })} onBackground={() => setSelected(null)}
        onRemark={saveRemark} />
      <StarTrail />

      <AnimatePresence mode="wait">
        {view !== 'map' ? (
          <motion.main key={view} className="absolute inset-0 z-20"
            initial={{ opacity: 0, y: 10, filter: 'blur(2px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.14 } }} transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}>
            {view === 'home'
              ? <HomeView home={home} onOpenNode={openId} onAction={homeAction} onSettings={() => setSettings(true)} />
              : <LibraryView graph={graph} onOpen={open} />}
          </motion.main>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {panelOpen && graph && sel ? (
          <NotePanel key="panel" node={sel} graph={graph} onClose={() => setSelected(null)} onNavigate={openId}
            onWatched={setWatched} onView={(id, s) => api.event(id, 'view', { seconds: s }).then(() => loadGraph()).catch(() => {})} />
        ) : null}
      </AnimatePresence>

      <TopBar view={view} onView={setView} live={liveRows.length} liveLabel={liveRows[0]?.step_label ? `${liveRows[0].step_label}…` : undefined}
        flags={home?.flags.filter((f) => f.level !== 'info').length ?? 0} onSearch={() => setSearch(true)} onSettings={() => setSettings(true)} />

      <AnimatePresence>
        {peek && peekNode && graph ? (
          <PeekMenu key="peek" node={peekNode} graph={graph} at={peek} onClose={() => setPeek(null)} onOpen={() => open(peekNode)}
            onWatched={(v) => { setPeek(null); void setWatched(peekNode.id, v) }}
            onReveal={() => { setPeek(null); revealInObsidian(peekNode.path) }}
            onRemove={() => { setPeek(null); setRemoving(peekNode) }} />
        ) : null}
      </AnimatePresence>

      {graph ? <RemoveDialog node={removing} graph={graph} onCancel={() => setRemoving(null)}
        onConfirm={(unsave) => { if (removing) void remove(removing, unsave) }} /> : null}
      <SearchPalette open={search} graph={graph} onClose={() => setSearch(false)} onPick={(n) => { setSearch(false); open(n) }} />
      <SettingsDialog open={settings} onOpenChange={setSettings} onSaved={() => void loadHome()} />
      <GlassToaster title="Notifications" side="bottom" align="end" />

      {error && !graph ? (
        <div className="absolute inset-0 z-50 grid place-items-center">
          <div className="bevel max-w-md p-6 text-center">
            <div className="font-serif text-[28px] italic">Can't reach the brain.</div>
            <p className="mt-2 text-ui text-ink-2">The local server on 127.0.0.1:8765 didn't answer ({error}). Restart it with
              <code className="mx-1 font-mono text-caption">launchctl kickstart -k gui/$(id -u)/com.reelsbrain.server</code>.</p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
