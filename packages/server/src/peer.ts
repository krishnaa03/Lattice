import { Rga, type Change, type Id, type Op, type State } from '@lattice/crdt'
import type { ClientMessage, Cursor, ServerMessage } from './protocol.ts'

export type Status = 'connecting' | 'online' | 'offline'

export type PeerEvents = {
  onReset?: (text: string) => void
  onChanges?: (changes: Change[]) => void
  onOps?: (site: string, ops: Op[]) => void
  onPresence?: (cursors: Cursor[]) => void
  onStatus?: (status: Status) => void
}

const MAX_BACKOFF_MS = 10_000

export class Peer {
  doc: Rga
  status: Status = 'connecting'
  readonly site: string
  readonly cursors = new Map<string, Cursor>()
  private readonly url: string
  private readonly name: string
  private readonly events: PeerEvents
  private socket: WebSocket | null = null
  private anchor: Id | null = null
  private attempt = 0
  private closed = false
  private retry: ReturnType<typeof setTimeout> | undefined

  constructor(url: string, site: string, name: string, events: PeerEvents = {}) {
    this.url = url
    this.site = site
    this.name = name
    this.events = events
    this.doc = new Rga(site)
    this.open()
  }

  edit(index: number, deleteCount: number, text: string): Op[] {
    const ops = [...this.doc.delete(index, deleteCount), ...this.doc.insert(index, text)]
    if (ops.length > 0) this.send({ t: 'ops', ops })
    return ops
  }

  moveCursor(index: number): void {
    this.anchor = this.doc.anchorAt(index)
    this.send({ t: 'cursor', name: this.name, anchor: this.anchor })
  }

  close(): void {
    this.closed = true
    clearTimeout(this.retry)
    this.socket?.close()
  }

  private open(): void {
    this.setStatus('connecting')
    const socket = new WebSocket(this.url)
    this.socket = socket
    socket.onopen = () => this.connected()
    socket.onmessage = (event) => this.receive(JSON.parse(String(event.data)) as ServerMessage)
    socket.onclose = () => this.disconnected()
  }

  private connected(): void {
    this.attempt = 0
    this.setStatus('online')
    const ops = this.doc.ops()
    if (ops.length > 0) this.send({ t: 'ops', ops })
    this.send({ t: 'cursor', name: this.name, anchor: this.anchor })
  }

  private disconnected(): void {
    this.setStatus('offline')
    if (this.closed) return
    this.retry = setTimeout(() => this.open(), Math.min(MAX_BACKOFF_MS, 250 * 2 ** this.attempt++))
  }

  private setStatus(status: Status): void {
    this.status = status
    this.events.onStatus?.(status)
  }

  private send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private receive(message: ServerMessage): void {
    if (message.t === 'snapshot') this.merge(message.state, message.cursors)
    if (message.t === 'ops') this.applyRemote(message.site, message.ops)
    if (message.t === 'cursor') this.cursors.set(message.cursor.site, message.cursor)
    if (message.t === 'leave') this.cursors.delete(message.site)
    this.events.onPresence?.([...this.cursors.values()])
  }

  private merge(state: State, cursors: Cursor[]): void {
    this.cursors.clear()
    for (const cursor of cursors) if (cursor.site !== this.site) this.cursors.set(cursor.site, cursor)
    if (this.doc.empty()) {
      this.doc = Rga.from(this.site, state)
      this.events.onReset?.(this.doc.text())
      return
    }
    this.notify(Rga.from(this.site, state).ops().flatMap((op) => this.doc.apply(op)))
  }

  private applyRemote(site: string, ops: Op[]): void {
    const changes = ops.flatMap((op) => this.doc.apply(op))
    this.events.onOps?.(site, ops)
    this.notify(changes)
  }

  private notify(changes: Change[]): void {
    if (changes.length > 0) this.events.onChanges?.(changes)
  }
}
