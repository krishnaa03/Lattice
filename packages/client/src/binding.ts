import type { Change } from '@lattice/crdt'
import { Peer, type Status } from '@lattice/server/peer'
import type { Cursor } from '@lattice/server/protocol'
import { monaco } from './monaco.ts'

export type Presence = { status: Status; cursors: Cursor[] }

type Editor = monaco.editor.IStandaloneCodeEditor
type Model = monaco.editor.ITextModel

const COLORS = 8

export function colorOf(site: string): number {
  let hash = 0
  for (let i = 0; i < site.length; i++) hash = (hash * 31 + site.charCodeAt(i)) >>> 0
  return hash % COLORS
}

export function bind(editor: Editor, url: string, site: string, name: string, onPresence: (presence: Presence) => void): () => void {
  const model = editor.getModel()!
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  const decorations = editor.createDecorationsCollection()
  let remote = false
  let status: Status = 'connecting'
  let cursors: Cursor[] = []

  const quietly = (update: () => void) => {
    remote = true
    try {
      update()
    } finally {
      remote = false
    }
  }
  const publish = () => onPresence({ status, cursors })
  const paint = () => decorations.set(cursors.map((cursor) => decoration(model, peer.doc.indexOf(cursor.anchor), cursor)))

  const peer = new Peer(url, site, name, {
    onReset: (text) => quietly(() => model.setValue(text)),
    onChanges: (changes) => {
      quietly(() => changes.forEach((change) => replay(model, change)))
      paint()
    },
    onPresence: (next) => {
      cursors = next
      paint()
      publish()
    },
    onStatus: (next) => {
      status = next
      publish()
    },
  })

  const subscriptions = [
    model.onDidChangeContent((event) => {
      if (remote) return
      const changes = [...event.changes].sort((a, b) => b.rangeOffset - a.rangeOffset)
      for (const change of changes) peer.edit(change.rangeOffset, change.rangeLength, change.text)
      paint()
    }),
    editor.onDidChangeCursorPosition((event) => {
      if (!remote) peer.moveCursor(model.getOffsetAt(event.position))
    }),
  ]

  return () => {
    subscriptions.forEach((subscription) => subscription.dispose())
    decorations.clear()
    peer.close()
  }
}

function replay(model: Model, change: Change): void {
  const start = model.getPositionAt(change.index)
  const end = change.type === 'del' ? model.getPositionAt(change.index + 1) : start
  const text = change.type === 'ins' ? change.ch : ''
  model.applyEdits([{ range: monaco.Range.fromPositions(start, end), text }])
}

function decoration(model: Model, index: number, cursor: Cursor): monaco.editor.IModelDeltaDecoration {
  return {
    range: monaco.Range.fromPositions(model.getPositionAt(index)),
    options: {
      beforeContentClassName: `remote-cursor color-${colorOf(cursor.site)}`,
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    },
  }
}
