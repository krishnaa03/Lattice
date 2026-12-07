import { runScenario } from '@lattice/crdt/fuzz'
import { quick, write } from './machine.ts'

const scenarios = quick ? 2_000 : 100_000
const divergentSeeds: number[] = []
let ops = 0
let deliveries = 0
let replicas = 0

const started = performance.now()
for (let seed = 1; seed <= scenarios; seed++) {
  const outcome = runScenario(seed)
  ops += outcome.ops
  deliveries += outcome.deliveries
  replicas += outcome.replicas
  if (!outcome.converged) divergentSeeds.push(seed)
}
const elapsedMs = Math.round(performance.now() - started)

write('convergence', {
  benchmark: 'convergence',
  model: '2-5 replicas, 1-4 rounds of 0-5 concurrent edits each, edit positions biased to start/end, partial shuffled delivery each round, 20% duplicated deliveries, full shuffled delivery at the end',
  scenarios,
  seeds: `1..${scenarios}`,
  divergent: divergentSeeds.length,
  divergentSeeds: divergentSeeds.slice(0, 20),
  replicas,
  ops,
  deliveries,
  elapsedMs,
})
console.log(`${scenarios} scenarios, ${divergentSeeds.length} divergent, ${ops} ops, ${deliveries} deliveries, ${elapsedMs} ms`)
process.exitCode = divergentSeeds.length > 0 ? 1 : 0
