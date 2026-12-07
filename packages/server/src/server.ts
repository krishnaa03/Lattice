import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { Rga, type Op, type State } from '@lattice/crdt'
import { parseClientMessage, ROOM, SITE, type Cursor, type ServerMessage } from './protocol.ts'

export type Options = { port?: number; dbPath?: string; saveDelayMs?: number }
export type LatticeServer = { port: number; close: () => Promise<void> }

type Store = ReturnType<typeof openStore>
type Room = { name: string; doc: Rga; peers: Map<WebSocket, string>; cursors: Map<string, Cursor>; timer?: NodeJS.Timeout | undefined }

const MAX_PAYLOAD = 8 * 1024 * 1024

export async function startServer(options: Options = {}): Promise<LatticeServer> {
  const store = openStore(options.dbPath ?? ':memory:')
  const relay = new Relay(store, options.saveDelayMs ?? 250)
  const http = createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain' }).end('Connect over WebSocket to /rooms/<room>?site=<site>\n')
  })
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_PAYLOAD })
  wss.on('connection', (socket, request) => relay.connect(socket, request.url))
  await new Promise<void>((resolve) => http.listen(options.port ?? 0, resolve))
  return {
    port: (http.address() as AddressInfo).port,
    close: async () => {
      relay.close()
      for (const client of wss.clients) client.terminate()
      await new Promise((resolve) => wss.close(resolve))
      await new Promise((resolve) => http.close(resolve))
      store.close()
    },
  }
}

class Relay {
  private readonly rooms = new Map<string, Room>()
  private readonly store: Store
  private readonly saveDelayMs: number
  private closed = false

  constructor(store: Store, saveDelayMs: number) {
    this.store = store
    this.saveDelayMs = saveDelayMs
  }

  connect(socket: WebSocket, url: string | undefined): void {
    const target = parseTarget(url)
    if (!target) {
      socket.close(1008, 'invalid room or site')
      return
    }
    const room = this.room(target.room)
    room.peers.set(socket, target.site)
    send(socket, { t: 'snapshot', state: room.doc.state(), cursors: [...room.cursors.values()] })
    socket.on('message', (data) => this.receive(room, socket, target.site, data))
    socket.on('close', () => this.leave(room, socket, target.site))
  }

  close(): void {
    this.closed = true
    for (const room of this.rooms.values()) this.save(room)
    this.rooms.clear()
  }

  private room(name: string): Room {
    const existing = this.rooms.get(name)
    if (existing) return existing
    const room: Room = { name, doc: Rga.from('server', this.store.load(name)), peers: new Map(), cursors: new Map() }
    this.rooms.set(name, room)
    return room
  }

  private receive(room: Room, socket: WebSocket, site: string, data: RawData): void {
    const message = parseClientMessage(data.toString())
    if (message?.t === 'ops') this.relayOps(room, socket, site, message.ops)
    if (message?.t === 'cursor') this.relayCursor(room, socket, { site, name: message.name, anchor: message.anchor })
  }

  private relayOps(room: Room, socket: WebSocket, site: string, ops: Op[]): void {
    const fresh = ops.filter((op) => !room.doc.has(op))
    if (fresh.length === 0) return
    for (const op of fresh) room.doc.apply(op)
    broadcast(room, socket, { t: 'ops', site, ops: fresh })
    room.timer ??= setTimeout(() => this.save(room), this.saveDelayMs)
  }

  private relayCursor(room: Room, socket: WebSocket, cursor: Cursor): void {
    room.cursors.set(cursor.site, cursor)
    broadcast(room, socket, { t: 'cursor', cursor })
  }

  private leave(room: Room, socket: WebSocket, site: string): void {
    if (this.closed) return
    room.peers.delete(socket)
    if (![...room.peers.values()].includes(site)) {
      room.cursors.delete(site)
      broadcast(room, socket, { t: 'leave', site })
    }
    if (room.peers.size > 0) return
    this.save(room)
    this.rooms.delete(room.name)
  }

  private save(room: Room): void {
    clearTimeout(room.timer)
    room.timer = undefined
    this.store.save(room.name, room.doc.state())
  }
}

function parseTarget(url = '/'): { room: string; site: string } | null {
  const { pathname, searchParams } = new URL(url, 'http://localhost')
  const room = /^\/rooms\/([^/]+)$/.exec(pathname)?.[1] ?? ''
  const site = searchParams.get('site') ?? ''
  return ROOM.test(room) && SITE.test(site) ? { room, site } : null
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
}

function broadcast(room: Room, from: WebSocket, message: ServerMessage): void {
  const payload = JSON.stringify(message)
  for (const peer of room.peers.keys()) if (peer !== from && peer.readyState === peer.OPEN) peer.send(payload)
}

function openStore(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS documents (
      room TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)
  const select = db.prepare('SELECT state FROM documents WHERE room = ?')
  const upsert = db.prepare(
    'INSERT INTO documents (room, state, updated_at) VALUES (?, ?, ?) ON CONFLICT (room) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at',
  )
  return {
    load(room: string): State {
      const row = select.get(room) as { state: string } | undefined
      return row ? (JSON.parse(row.state) as State) : []
    },
    save(room: string, state: State): void {
      upsert.run(room, JSON.stringify(state), Date.now())
    },
    close(): void {
      db.close()
    },
  }
}
