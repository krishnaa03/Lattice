import { Rga, type Op } from './rga.ts'

export type Outcome = { converged: boolean; replicas: number; ops: number; deliveries: number }

type Random = { next: () => number; int: (n: number) => number }
type Replica = { doc: Rga; inbox: Op[] }

const ALPHABET = 'ab\n'

export function random(seed: number): Random {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n) => Math.floor(next() * n) }
}

export function runScenario(seed: number): Outcome {
  const rng = random(seed)
  const replicas: Replica[] = Array.from({ length: 2 + rng.int(4) }, (_, i) => ({ doc: new Rga(`r${i}`), inbox: [] }))
  const rounds = 1 + rng.int(4)
  let ops = 0
  let deliveries = 0
  for (let round = 0; round < rounds; round++) {
    for (const replica of replicas) ops += broadcast(replica, replicas, edit(replica.doc, rng))
    for (const replica of replicas) deliveries += deliver(replica, rng, rng.int(replica.inbox.length + 1))
  }
  for (const replica of replicas) deliveries += deliver(replica, rng, replica.inbox.length)
  return { converged: converged(replicas.map((r) => r.doc)), replicas: replicas.length, ops, deliveries }
}

export function converged(docs: readonly Rga[]): boolean {
  const [first, ...rest] = docs.map((doc) => JSON.stringify(doc.state()))
  return docs.every((doc) => doc.pendingCount() === 0) && rest.every((state) => state === first)
}

function edit(doc: Rga, rng: Random): Op[] {
  const made: Op[] = []
  for (let n = rng.int(6); n > 0; n--) made.push(...editOnce(doc, rng))
  return made
}

function editOnce(doc: Rga, rng: Random): Op[] {
  const length = doc.text().length
  const spot = [0, length, rng.int(length + 1)][rng.int(3)]!
  if (length === 0 || rng.next() < 0.6) return doc.insert(spot, word(rng))
  return doc.delete(Math.min(spot, length - 1), 1 + rng.int(3))
}

function word(rng: Random): string {
  let out = ''
  for (let n = 1 + rng.int(3); n > 0; n--) out += ALPHABET.charAt(rng.int(ALPHABET.length))
  return out
}

function broadcast(from: Replica, replicas: readonly Replica[], made: Op[]): number {
  for (const replica of replicas) if (replica !== from) replica.inbox.push(...made)
  return made.length
}

function deliver(replica: Replica, rng: Random, count: number): number {
  shuffle(replica.inbox, rng)
  const batch = replica.inbox.splice(0, count)
  const duplicates = batch.filter(() => rng.next() < 0.2)
  for (const op of [...batch, ...duplicates]) replica.doc.apply(op)
  return batch.length + duplicates.length
}

function shuffle<T>(items: T[], rng: Random): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.int(i + 1)
    ;[items[i], items[j]] = [items[j]!, items[i]!]
  }
}
