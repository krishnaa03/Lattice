import type { Id, Op, State } from '@lattice/crdt'

export type Cursor = { readonly site: string; readonly name: string; readonly anchor: Id | null }

export type ClientMessage = { t: 'ops'; ops: Op[] } | { t: 'cursor'; name: string; anchor: Id | null }

export type ServerMessage =
  | { t: 'snapshot'; state: State; cursors: Cursor[] }
  | { t: 'ops'; site: string; ops: Op[] }
  | { t: 'cursor'; cursor: Cursor }
  | { t: 'leave'; site: string }

export const ROOM = /^[\w-]{1,64}$/
export const SITE = /^[\w-]{1,32}$/
const MAX_NAME = 64

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null

function toId(value: unknown): Id | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const [counter, site] = value as unknown[]
  const valid = Number.isSafeInteger(counter) && (counter as number) > 0 && typeof site === 'string' && SITE.test(site)
  return valid ? [counter as number, site as string] : null
}

function toAnchor(value: unknown): Id | null | undefined {
  return value === null ? null : (toId(value) ?? undefined)
}

function toOp(value: unknown): Op | null {
  if (!isFields(value)) return null
  const id = toId(value.id)
  if (!id) return null
  if (value.type === 'del') return { type: 'del', id }
  const after = toAnchor(value.after)
  const ch = value.ch
  const valid = value.type === 'ins' && after !== undefined && typeof ch === 'string' && ch.length === 1
  return valid ? { type: 'ins', id, after, ch } : null
}

function toOps(value: unknown): ClientMessage | null {
  if (!Array.isArray(value)) return null
  const ops = value.map(toOp)
  return ops.every((op) => op !== null) ? { t: 'ops', ops: ops as Op[] } : null
}

function toCursor(fields: Fields): ClientMessage | null {
  const anchor = toAnchor(fields.anchor)
  const name = fields.name
  const valid = anchor !== undefined && typeof name === 'string' && name.length <= MAX_NAME
  return valid ? { t: 'cursor', name: name as string, anchor } : null
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let message: unknown
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isFields(message)) return null
  if (message.t === 'ops') return toOps(message.ops)
  if (message.t === 'cursor') return toCursor(message)
  return null
}
