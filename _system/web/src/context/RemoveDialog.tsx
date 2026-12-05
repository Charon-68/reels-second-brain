import { useEffect, useState } from 'react'
import { Switch } from '@/components/liquid-glass/controls/Switch'
import { GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription, GlassDialogFooter, GlassDialogTitle } from '@/components/liquid-glass/glass-dialog'
import type { GraphData, GraphNode } from '@/lib/types'

interface Props {
  node: GraphNode | null
  graph: GraphData
  onCancel: () => void
  onConfirm: (unsave: boolean) => void
}

/** The question before a node goes: what happens to its note, its links and its Reel. */
export function RemoveDialog({ node, graph, onCancel, onConfirm }: Props) {
  const [unsave, setUnsave] = useState(true)
  const shared = node
    ? node.reels.filter((c) => graph.nodes.some((n) => n.id !== node.id && n.reels.includes(c)))
    : []
  const own = node ? node.reels.filter((c) => !shared.includes(c)) : []
  useEffect(() => setUnsave(own.length > 0), [node?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <GlassDialog alert open={!!node} onOpenChange={(open) => { if (!open) onCancel() }}>
      <GlassDialogContent>
        <GlassDialogTitle>Remove “{node?.id}”?</GlassDialogTitle>
        <GlassDialogDescription>
          The note moves to <code className="font-mono text-[0.9em]">_archive/</code> and links to it become plain text. You can undo this right after.
        </GlassDialogDescription>
        <div className="mt-1 flex flex-col gap-3 text-[13px] opacity-90">
          {own.length ? (
            <Switch label="Also unsave the Reel on Instagram" checked={unsave} onChange={setUnsave} color="#ff453a"
              description={`The Brave extension removes ${own.join(', ')} from your Saved list next time Brave is open.`} />
          ) : null}
          {shared.length ? (
            <p className="opacity-75">Its Reel ({shared.join(', ')}) also feeds other nodes, so it stays saved.</p>
          ) : null}
        </div>
        <GlassDialogFooter>
          <GlassDialogClose>Cancel</GlassDialogClose>
          <GlassDialogClose variant="destructive" onClick={() => onConfirm(unsave && own.length > 0)}>Remove</GlassDialogClose>
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  )
}
