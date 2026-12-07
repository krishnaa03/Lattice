import { spawn, type ChildProcess } from 'node:child_process'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { key, type Op } from '@lattice/crdt'
import { converged, random } from '@lattice/crdt/fuzz'
import { Peer } from '@lattice/server/peer'
import { quick, summarize, write } from './machine.ts'

const SESSIONS = 8
const DURATION_MS = quick ? 2_000 : 30_000
const EDIT_INTERVAL_MS = 50
const DELETE_RATIO = 0.25
const LETTERS = 'abcdefghij'
const LAG_RESOLUTION_MS = 10

type Random = ReturnType<typeof random>

const sentAt = new Map<string, number>()
const arrivals = new Map<string, number[]>()
const duplicates = new Set<string>()
const opKey = (op: Op) => `${op.type}:${key(op.id)}`

const server = spawn(process.execPath, [fileURLToPath(new URL('../packages/server/src/main.ts', import.meta.url))], {
  env: { ...process.env, PORT: '0', LATTICE_DB: ':memory:' },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const port = await listeningPort(server)
const url = (site: string) => `ws://127.0.0.1:${port}/rooms/bench?site=${site}`

const peers = Array.from({ length: SESSIONS }, (_, i) => new Peer(url(`s${i}`), `s${i}`, `s${i}`, { onOps: (_site, ops) => arrive(ops) }))
await until(() => peers.every((peer) => peer.status === 'online'))

const lag = monitorEventLoopDelay({ resolution: LAG_RESOLUTION_MS })
lag.enable()
const rngs = peers.map((_, i) => random(i + 1))
const timers = peers.map((peer, i) => setInterval(() => edit(peer, rngs[i]!), EDIT_INTERVAL_MS))
await sleep(DURATION_MS)
timers.forEach(clearInterval)
lag.disable()

await until(() => [...sentAt.keys()].every((k) => duplicates.has(k) || (arrivals.get(k)?.length ?? 0) >= SESSIONS - 1), 10_000).catch(() => undefined)
const observer = await join()
const result = measure()
const replicasConverged = converged([...peers.map((peer) => peer.doc), observer.doc])

write('latency', {
  benchmark: 'latency',
  setup: `${SESSIONS} WebSocket sessions in one Node process, server in a separate process, loopback, one edit per session every ${EDIT_INTERVAL_MS} ms at a random position (${DELETE_RATIO * 100}% deletes) for ${DURATION_MS / 1000} s`,
  sessions: SESSIONS,
  durationMs: DURATION_MS,
  editsPerSecond: (SESSIONS * 1000) / EDIT_INTERVAL_MS,
  opsSent: sentAt.size,
  concurrentDuplicateDeletes: duplicates.size,
  missingDeliveries: result.missing,
  broadcastMs: summarize(result.broadcast),
  syncMs: summarize(result.sync),
  benchEventLoopLagMs: { p50: lagMs(lag.percentile(50)), p99: lagMs(lag.percentile(99)), max: lagMs(lag.max) },
  converged: replicasConverged,
  finalLength: observer.doc.text().length,
})
console.log(`broadcast p99 ${summarize(result.broadcast).p99} ms, sync p99 ${summarize(result.sync).p99} ms, converged ${replicasConverged}`)

for (const peer of [...peers, observer]) peer.close()
server.kill()
process.exitCode = replicasConverged && result.missing === 0 ? 0 : 1

function lagMs(nanoseconds: number): number {
  return Number(Math.max(0, nanoseconds / 1e6 - LAG_RESOLUTION_MS).toFixed(3))
}

function edit(peer: Peer, rng: Random): void {
  const length = peer.doc.text().length
  const remove = length > 0 && rng.next() < DELETE_RATIO
  const at = rng.int(remove ? length : length + 1)
  const started = performance.now()
  const ops = remove ? peer.edit(at, 1, '') : peer.edit(at, 0, LETTERS.charAt(rng.int(LETTERS.length)))
  for (const op of ops) track(opKey(op), started)
}

function track(k: string, started: number): void {
  if (sentAt.has(k)) duplicates.add(k)
  else sentAt.set(k, started)
}

function arrive(ops: Op[]): void {
  const now = performance.now()
  for (const op of ops) {
    const k = opKey(op)
    const list = arrivals.get(k)
    if (list) list.push(now)
    else arrivals.set(k, [now])
  }
}

function measure() {
  const broadcast: number[] = []
  const sync: number[] = []
  let missing = 0
  for (const [k, started] of sentAt) {
    if (duplicates.has(k)) continue
    const received = arrivals.get(k) ?? []
    if (received.length < SESSIONS - 1) missing++
    else {
      for (const at of received) broadcast.push(at - started)
      sync.push(Math.max(...received) - started)
    }
  }
  return { broadcast, sync, missing }
}

async function join(): Promise<Peer> {
  let ready = false
  const observer = new Peer(url('observer'), 'observer', 'observer', { onReset: () => (ready = true) })
  await until(() => ready)
  return observer
}

async function listeningPort(child: ChildProcess): Promise<number> {
  for await (const line of createInterface({ input: child.stdout! })) {
    const match = /listening on (\d+)/.exec(line)
    if (match) return Number(match[1])
  }
  throw new Error('server exited before listening')
}

async function until(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time')
    await sleep(5)
  }
}
