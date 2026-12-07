import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runScenario } from './fuzz.ts'
import { Rga, type Op } from './rga.ts'

const sync = (from: Rga, to: Rga, ops: readonly Op[]) => ops.flatMap((op) => to.apply(op))

test('local inserts and deletes edit the visible text', () => {
  const doc = new Rga('a')
  doc.insert(0, 'helo')
  doc.insert(3, 'l')
  doc.delete(0, 1)
  assert.equal(doc.text(), 'ello')
})

test('concurrent inserts at the same position converge in both delivery orders', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  const fromA = a.insert(0, 'xx')
  const fromB = b.insert(0, 'yy')
  sync(a, b, fromA)
  sync(b, a, fromB)
  assert.equal(a.text(), b.text())
  assert.match(a.text(), /^(xxyy|yyxx)$/)
})

test('a delete that arrives before its insert is buffered and applied later', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  const inserted = a.insert(0, 'hi')
  const deleted = a.delete(0, 1)
  assert.deepEqual(sync(a, b, deleted), [])
  assert.equal(b.pendingCount(), 1)
  sync(a, b, inserted)
  assert.equal(b.text(), 'i')
  assert.equal(b.pendingCount(), 0)
})

test('an insert whose origin is missing waits for the origin', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  const [h, i] = a.insert(0, 'hi')
  assert.deepEqual(b.apply(i!), [])
  assert.deepEqual(b.apply(h!), [
    { type: 'ins', index: 0, ch: 'h' },
    { type: 'ins', index: 1, ch: 'i' },
  ])
})

test('duplicate delivery is idempotent', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  const ops = [...a.insert(0, 'abc'), ...a.delete(1, 1)]
  sync(a, b, ops)
  assert.deepEqual(sync(a, b, ops), [])
  assert.equal(b.text(), 'ac')
})

test('remote changes report visible indices a view can replay', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  sync(a, b, a.insert(0, 'ace'))
  const changes = sync(a, b, [...a.insert(1, 'b'), ...a.delete(3, 1)])
  assert.deepEqual(changes, [
    { type: 'ins', index: 1, ch: 'b' },
    { type: 'del', index: 3 },
  ])
})

test('state round-trips and keeps the clock ahead of existing ids', () => {
  const a = new Rga('a')
  a.insert(0, 'hello')
  a.delete(0, 1)
  const copy = Rga.from('b', a.state())
  assert.equal(copy.text(), 'ello')
  const [op] = copy.insert(0, 'x')
  assert.ok(op!.id[0] > 5)
})

test('cursor anchors follow their character through remote edits', () => {
  const a = new Rga('a')
  const b = new Rga('b')
  sync(a, b, a.insert(0, 'world'))
  const anchor = b.anchorAt(2)
  sync(a, b, a.insert(0, 'hello '))
  assert.equal(b.indexOf(anchor), 8)
  sync(a, b, a.delete(7, 1))
  assert.equal(b.indexOf(anchor), 7)
})

test('2,000 seeded adversarial scenarios converge', () => {
  for (let seed = 1; seed <= 2_000; seed++) assert.ok(runScenario(seed).converged, `seed ${seed} diverged`)
})
