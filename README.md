# Lattice

A real-time collaborative code editor built on a hand-written RGA (Replicated Growable Array)
sequence CRDT. Any number of browser tabs edit the same document at once; every replica converges to
the same text regardless of delivery order, duplicates or reconnects, with no central lock and no
operational transformation.

TypeScript monorepo: the CRDT has no dependencies, the sync server is a WebSocket relay that persists
rooms to SQLite, and the client is React with Monaco and live remote cursors.

## Run it

Requires Node 24 or newer (the code uses Node's built-in TypeScript type stripping, `node:sqlite`,
`node:test` and the global `WebSocket` client).

```sh
npm install
npm run dev
```

Open http://localhost:5173, then open the same URL (it includes the room as `#room-id`) in a second
tab or browser. The dev server starts the sync server on port 4001 and stores rooms in `lattice.db`.

| Command | What it does |
| --- | --- |
| `npm test` | CRDT unit tests, 2,000 fuzz scenarios, server integration tests |
| `npm run typecheck` | `tsc` over every package, the benchmarks and the Vite config |
| `npm run bench` | 100,000-scenario convergence fuzz and the 8-session latency run |
| `npm start` | standalone sync server (`PORT`, `LATTICE_DB`) |

## How it works

```
 Browser tab                                   Sync server (Node)
 ┌───────────────────────────────┐             ┌─────────────────────────────────┐
 │ Monaco ── binding ── Peer     │  WebSocket  │ Relay: per-room RGA replica     │
 │            │          │  ▲    │ ──── ops ──►│   drops ops it already has      │
 │            ▼          ▼  │    │ ◄── ops ────│   rebroadcasts fresh ops        │
 │         remote     RGA replica│ ◄─ snapshot │ SQLite: one row per room        │
 │         cursors               │             │   (debounced, on last leave)    │
 └───────────────────────────────┘             └─────────────────────────────────┘
```

**The CRDT** (`packages/crdt/src/rga.ts`). Every character is an item with a unique id
`[counter, site]` and the id of the character it was typed after. Counters are Lamport clocks, so a new
character's id is larger than every id its author had seen. A remote insert starts right after its
origin and skips past items with larger ids; ties on the counter break on the site id. Deletes mark
an item as a tombstone instead of removing it, so later inserts can still find their origin. An op
whose origin or target has not arrived yet waits in a pending buffer and is applied when its
dependency lands, and re-delivering an op is a no-op. Applying an op returns the visible-index
changes it caused, which the client replays into Monaco.

**Sync** (`packages/server`). A `Peer` holds a replica and a socket. On connect the server sends a
snapshot of the room; the peer adopts it (or merges it, if it already has local state) and sends every
op it has, so edits made while offline reach the room after a reconnect. Reconnects back off
exponentially up to 10 s. The server filters out ops it already has, applies the rest to its own
replica and relays them. Every client message is validated before it is used.

**Cursors.** A cursor is stored as the id of the character before it, not as an offset, so it stays
on the right character while other people type above it. Each peer gets one of eight colors from a
hash of its site id.

## Results

Recorded on an Apple M1 Pro (8 cores, 16 GB), macOS (Darwin 27.2.0, arm64), Node v26.14.0. Raw
output: [`bench/results/convergence.json`](bench/results/convergence.json) and
[`bench/results/latency.json`](bench/results/latency.json).

### Convergence under adversarial delivery

`bench/convergence.ts` runs seeds 1–100,000. Each scenario has 2–5 replicas and 1–4 rounds in which
every replica makes 0–5 concurrent edits, with insert and delete positions biased to the start and end
of the document so edits collide. Each round delivers a random share of each replica's inbox in
shuffled order with 20% of deliveries duplicated, so deletes routinely arrive before their inserts and
inserts before their origins. At the end everything is delivered and every replica's full state
(text, tombstones and order) is compared.

| Scenarios | Divergent | Replicas | Ops | Deliveries | Time |
| --- | --- | --- | --- | --- | --- |
| 100,000 | **0** | 350,100 | 3,995,077 | 13,697,278 | 13.9 s |

The harness catches real bugs: breaking the RGA tie-break makes 1,826 of the first 2,000 seeds
diverge, and making deletes non-idempotent makes 1,701 diverge.

### Latency with 8 concurrent sessions

`bench/latency.ts` starts the server in its own process and connects 8 sessions over loopback. Each
session edits a random position every 50 ms (160 edits/s in total, 25% deletes) for 30 s. Broadcast
latency is from an op being created to its arrival at one other session; sync latency is until the
last of the other 7 sessions has it.

| Metric | Samples | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- | --- |
| Broadcast | 32,788 | 0.88 ms | 3.07 ms | 5.66 ms | 17.23 ms |
| Sync to all 7 peers | 4,684 | 1.14 ms | 3.59 ms | 6.13 ms | 17.23 ms |

4,686 ops, 0 missing deliveries, and all 8 replicas plus a late joiner ended with identical state
(2,404 characters).

What these numbers do and do not mean:

- They are loopback on one machine, so they measure the relay and the CRDT, not a network. Add your
  round-trip time for real users.
- All 8 sessions share one Node process, whose event loop lagged by 1.04 ms at p50 and 7.14 ms at p99
  during the run. That lag is included in the figures above.
- The sessions are headless `Peer`s, the same class the browser uses, without Monaco rendering.

## Limits

- The server is a single process. Active rooms live in memory, and each save writes the room's whole
  state as one JSON row.
- Tombstones are never collected, and position lookups are linear scans, which is fine for documents of
  tens of thousands of characters.
- A reconnecting peer resends its whole op history; the server discards what it already has. Version
  vectors would shrink that to the missing ops.
- Peers are trusted not to forge ids that belong to other sites.
- Text is indexed in UTF-16 code units to match Monaco, so two people editing the same emoji at the
  same moment can split its surrogate pair.

## Layout

```
packages/crdt     RGA, seeded fuzz harness, unit tests
packages/server   WebSocket relay, SQLite store, protocol validation, Peer, integration tests
packages/client   React + Monaco app, editor binding, Vite config that embeds the sync server
bench             convergence and latency benchmarks, results
```

## License

MIT
