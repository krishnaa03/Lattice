import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Peer } from './peer.ts'
import { startServer, type LatticeServer } from './server.ts'

const dir = mkdtempSync(join(tmpdir(), 'lattice-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const peers: Peer[] = []
after(() => peers.forEach((peer) => peer.close()))

function connect(server: LatticeServer, room: string, site: string): Peer {
  const peer = new Peer(`ws://127.0.0.1:${server.port}/rooms/${room}?site=${site}`, site, site)
  peers.push(peer)
  return peer
}

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await sleep(5)
  }
}

test('concurrent edits converge on every peer and a late joiner receives the snapshot', async () => {
  const server = await startServer()
  const a = connect(server, 'converge', 'a')
  const b = connect(server, 'converge', 'b')
  await until(() => a.status === 'online' && b.status === 'online')
  a.edit(0, 0, 'hello')
  b.edit(0, 0, 'world')
  await until(() => a.doc.text().length === 10 && a.doc.text() === b.doc.text())
  const c = connect(server, 'converge', 'c')
  await until(() => c.doc.text() === a.doc.text())
  await server.close()
})

test('a document survives a server restart', async () => {
  const dbPath = join(dir, 'restart.db')
  const first = await startServer({ dbPath })
  const a = connect(first, 'durable', 'a')
  await until(() => a.status === 'online')
  a.edit(0, 0, 'persisted')
  await sleep(50)
  a.close()
  await first.close()
  const second = await startServer({ dbPath })
  const b = connect(second, 'durable', 'b')
  await until(() => b.doc.text() === 'persisted')
  await second.close()
})

test('edits made while offline are pushed after reconnecting', async () => {
  const dbPath = join(dir, 'offline.db')
  const first = await startServer({ dbPath })
  const a = connect(first, 'offline', 'a')
  const b = connect(first, 'offline', 'b')
  await until(() => a.status === 'online' && b.status === 'online')
  a.edit(0, 0, 'shared ')
  await until(() => b.doc.text() === 'shared ')
  await first.close()
  await until(() => a.status !== 'online')
  a.edit(7, 0, 'offline')
  const second = await startServer({ dbPath, port: first.port })
  await until(() => b.doc.text() === 'shared offline', 10_000)
  assert.equal(a.doc.text(), b.doc.text())
  await second.close()
})

test('cursors are shared and removed when their peer leaves', async () => {
  const server = await startServer()
  const a = connect(server, 'cursors', 'a')
  const b = connect(server, 'cursors', 'b')
  await until(() => a.status === 'online' && b.status === 'online')
  a.edit(0, 0, 'abc')
  a.moveCursor(2)
  await until(() => b.doc.text() === 'abc' && b.cursors.get('a')?.anchor !== null && b.cursors.has('a'))
  assert.equal(b.doc.indexOf(b.cursors.get('a')!.anchor), 2)
  a.close()
  await until(() => !b.cursors.has('a'))
  await server.close()
})

test('malformed messages are dropped and the room keeps working', async () => {
  const server = await startServer()
  const a = connect(server, 'hostile', 'a')
  await until(() => a.status === 'online')
  const raw = new WebSocket(`ws://127.0.0.1:${server.port}/rooms/hostile?site=evil`)
  await new Promise((resolve) => (raw.onopen = resolve))
  for (const payload of ['not json', '{"t":"ops","ops":[{"type":"ins"}]}', '{"t":"ops","ops":[{"type":"ins","id":[1,"x"],"after":null,"ch":"too long"}]}', '[]', 'null']) raw.send(payload)
  a.edit(0, 0, 'ok')
  const b = connect(server, 'hostile', 'b')
  await until(() => b.doc.text() === 'ok')
  raw.close()
  await server.close()
})

test('connections without a valid room or site are refused', async () => {
  const server = await startServer()
  const raw = new WebSocket(`ws://127.0.0.1:${server.port}/rooms/bad%20room?site=a`)
  const code = await new Promise<number>((resolve) => (raw.onclose = (event) => resolve(event.code)))
  assert.equal(code, 1008)
  await server.close()
})
