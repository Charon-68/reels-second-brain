import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ready } from './api'
import type { GraphData, GraphNode, HomeData } from './types'

/** Graph + Home data, polled. Home polls fast while anything is processing (the live queue). */
export function useBrain() {
  const [graph, setGraph] = useState<GraphData | null>(null)
  const [home, setHome] = useState<HomeData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const graphStamp = useRef('')

  const loadGraph = useCallback(async () => {
    try {
      await ready
      const g = await api.graph()
      setGraph(g)
      setError(null)
      return g
    } catch (e) {
      setError(String((e as Error).message || e))
      return null
    }
  }, [])

  const loadHome = useCallback(async () => {
    try {
      await ready
      const h = await api.home()
      setHome(h)
      // a Reel finished or a node changed: refresh the map so new nodes bloom in
      const stamp = h.queue.map((r) => `${r.code}:${r.stage}`).join('|') + `#${h.stats.nodes}`
      if (graphStamp.current && stamp !== graphStamp.current) void loadGraph()
      graphStamp.current = stamp
      return h
    } catch {
      return null
    }
  }, [loadGraph])

  useEffect(() => {
    void loadGraph()
    void loadHome()
  }, [loadGraph, loadHome])

  const live = home?.queue.some((r) => r.stage === 'live') ?? false
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void loadHome() }, live ? 2500 : 9000)
    return () => clearInterval(t)
  }, [live, loadHome])

  /** Optimistic local change to one node (e.g. watched toggled) before the server confirms. */
  const patchNode = useCallback((id: string, patch: Partial<GraphNode>) => {
    setGraph((g) => (g ? { ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) } : g))
  }, [])

  return { graph, home, error, loadGraph, loadHome, patchNode }
}
