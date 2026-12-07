export type Id = readonly [counter: number, site: string]
export type Insert = { readonly type: 'ins'; readonly id: Id; readonly after: Id | null; readonly ch: string }
export type Delete = { readonly type: 'del'; readonly id: Id }
export type Op = Insert | Delete
export type Change = { readonly type: 'ins'; readonly index: number; readonly ch: string } | { readonly type: 'del'; readonly index: number }
export type State = readonly (readonly [id: Id, after: Id | null, ch: string, deleted: boolean])[]

type Item = { readonly id: Id; readonly after: Id | null; readonly ch: string; deleted: boolean }

export const key = (id: Id): string => `${id[0]}@${id[1]}`

export function compareIds(a: Id, b: Id): number {
  if (a[0] !== b[0]) return a[0] - b[0]
  if (a[1] === b[1]) return 0
  return a[1] < b[1] ? -1 : 1
}

export class Rga {
  readonly site: string
  private readonly items: Item[] = []
  private readonly byKey = new Map<string, Item>()
  private pending: Op[] = []
  private clock = 0

  constructor(site: string) {
    this.site = site
  }

  static from(site: string, state: State): Rga {
    const doc = new Rga(site)
    for (const [id, after, ch, deleted] of state) doc.append({ id, after, ch, deleted })
    return doc
  }

  empty(): boolean {
    return this.items.length === 0
  }

  text(): string {
    let out = ''
    for (const item of this.items) if (!item.deleted) out += item.ch
    return out
  }

  state(): State {
    return this.items.map((item) => [item.id, item.after, item.ch, item.deleted] as const)
  }

  ops(): Op[] {
    const inserts = this.items.map((item): Op => ({ type: 'ins', id: item.id, after: item.after, ch: item.ch }))
    const deletes = this.items.filter((item) => item.deleted).map((item): Op => ({ type: 'del', id: item.id }))
    return [...inserts, ...deletes]
  }

  pendingCount(): number {
    return this.pending.length
  }

  has(op: Op): boolean {
    const item = this.byKey.get(key(op.id))
    return op.type === 'ins' ? item !== undefined : item?.deleted === true
  }

  insert(index: number, text: string): Insert[] {
    let after = this.anchorAt(index)
    const ops: Insert[] = []
    for (let i = 0; i < text.length; i++) {
      const op: Insert = { type: 'ins', id: [this.clock + 1, this.site], after, ch: text.charAt(i) }
      this.integrate(op)
      ops.push(op)
      after = op.id
    }
    return ops
  }

  delete(index: number, length: number): Delete[] {
    const targets = this.visible().slice(index, index + length)
    for (const item of targets) item.deleted = true
    return targets.map((item) => ({ type: 'del', id: item.id }))
  }

  anchorAt(index: number): Id | null {
    const visible = this.visible()
    return visible[Math.min(index, visible.length) - 1]?.id ?? null
  }

  indexOf(anchor: Id | null): number {
    const target = anchor && this.byKey.get(key(anchor))
    if (!target) return 0
    let index = 0
    for (const item of this.items) {
      if (!item.deleted) index++
      if (item === target) break
    }
    return index
  }

  apply(op: Op): Change[] {
    const changes: Change[] = []
    if (this.tryApply(op, changes)) this.drainPending(changes)
    else this.pending.push(op)
    return changes
  }

  private tryApply(op: Op, changes: Change[]): boolean {
    return op.type === 'ins' ? this.applyInsert(op, changes) : this.applyDelete(op, changes)
  }

  private applyInsert(op: Insert, changes: Change[]): boolean {
    if (this.byKey.has(key(op.id))) return true
    const pos = this.integrate(op)
    if (pos < 0) return false
    changes.push({ type: 'ins', index: this.visibleBefore(pos), ch: op.ch })
    return true
  }

  private applyDelete(op: Delete, changes: Change[]): boolean {
    const item = this.byKey.get(key(op.id))
    if (!item) return false
    if (item.deleted) return true
    changes.push({ type: 'del', index: this.visibleBefore(this.items.indexOf(item)) })
    item.deleted = true
    return true
  }

  private drainPending(changes: Change[]): void {
    let waiting = this.pending.length
    while (waiting > 0) {
      this.pending = this.pending.filter((op) => !this.tryApply(op, changes))
      if (this.pending.length === waiting) return
      waiting = this.pending.length
    }
  }

  private integrate(op: Insert): number {
    const start = this.originEnd(op.after)
    if (start < 0) return -1
    let pos = start
    while (pos < this.items.length && compareIds(this.items[pos]!.id, op.id) > 0) pos++
    this.items.splice(pos, 0, this.register({ id: op.id, after: op.after, ch: op.ch, deleted: false }))
    return pos
  }

  private originEnd(after: Id | null): number {
    if (!after) return 0
    const origin = this.byKey.get(key(after))
    return origin ? this.items.indexOf(origin) + 1 : -1
  }

  private append(item: Item): void {
    this.items.push(this.register(item))
  }

  private register(item: Item): Item {
    this.byKey.set(key(item.id), item)
    this.clock = Math.max(this.clock, item.id[0])
    return item
  }

  private visible(): Item[] {
    return this.items.filter((item) => !item.deleted)
  }

  private visibleBefore(pos: number): number {
    let count = 0
    for (let i = 0; i < pos; i++) if (!this.items[i]!.deleted) count++
    return count
  }
}
