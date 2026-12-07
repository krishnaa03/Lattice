import { mkdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

export const quick = Boolean(process.env.QUICK)

export function machine() {
  return {
    cpu: os.cpus()[0]?.model ?? 'unknown',
    cores: os.availableParallelism(),
    memoryGb: Number((os.totalmem() / 2 ** 30).toFixed(1)),
    os: `${os.type()} ${os.release()} (${os.arch()})`,
    node: process.version,
  }
}

export function write(name: string, result: object): void {
  const dir = new URL('./results/', import.meta.url)
  mkdirSync(dir, { recursive: true })
  const file = new URL(`${name}${quick ? '.quick' : ''}.json`, dir)
  writeFileSync(file, `${JSON.stringify({ ...result, recordedAt: new Date().toISOString(), machine: machine() }, null, 2)}\n`)
  console.log(`wrote ${fileURLToPath(file)}`)
}

export function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b)
  const at = (q: number) => round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0)
  const mean = sorted.reduce((sum, value) => sum + value, 0) / Math.max(1, sorted.length)
  return { samples: sorted.length, mean: round(mean), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(sorted.at(-1) ?? 0) }
}

const round = (value: number) => Math.round(value * 1000) / 1000
