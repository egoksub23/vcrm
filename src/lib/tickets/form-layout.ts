import type { TicketCustomValues, TicketFieldDefinition } from '@/types'
import { isEmptyValue } from './custom-fields'

/**
 * Where each field sits on the New ticket form (migration 270). A layout names
 * built-in fields by key and the workspace's own by `custom:<id>`. It is always
 * read through `resolveLayout`, which drops what no longer exists and adds what
 * the saved layout does not know about, so a field can never vanish by accident.
 */
export const BUILTIN_FIELDS = [
  'type',
  'customer',
  'summary',
  'description',
  'assignee',
  'team',
  'priority',
  'due_date',
  'labels',
  'attachments',
] as const
export type BuiltinField = (typeof BUILTIN_FIELDS)[number]

/** Every ticket needs these: they can move, not leave. */
export const LOCKED_FIELDS: readonly string[] = ['type', 'customer', 'summary']
/** Always filled in, so "required" means nothing for them. Priority starts as Normal. */
const ALWAYS_FILLED: readonly string[] = [...LOCKED_FIELDS, 'priority']

export type FieldWidth = 'half' | 'full'
export interface LayoutItem {
  key: string
  width: FieldWidth
  /** Built-in fields only; the workspace's own fields carry it on their definition. */
  required?: boolean
}
export interface LayoutSection {
  id: string
  title: string
  items: LayoutItem[]
}
export interface FormLayout {
  sections: LayoutSection[]
  /** Fields taken off the form. */
  hidden: string[]
}
export interface StoredLayout {
  category: string
  layout: FormLayout
}

const CUSTOM = 'custom:'
const KEY = /^custom:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const MAX_SECTIONS = 20
const MAX_ITEMS = 200
export const MAX_SECTION_TITLE = 80

export const customKey = (id: string) => CUSTOM + id
/** The definition id in a key, or null for a built-in field. */
export const customId = (key: string) => (key.startsWith(CUSTOM) ? key.slice(CUSTOM.length) : null)
export const isBuiltin = (key: string): key is BuiltinField => (BUILTIN_FIELDS as readonly string[]).includes(key)
export const isLocked = (key: string) => LOCKED_FIELDS.includes(key)
export const canRequire = (key: string) => isBuiltin(key) && !ALWAYS_FILLED.includes(key)

const HALF: readonly string[] = ['assignee', 'team', 'priority', 'due_date']
const defaultWidth = (key: string): FieldWidth => (HALF.includes(key) ? 'half' : 'full')
const newItem = (key: string): LayoutItem => ({ key, width: defaultWidth(key) })

/** The original form: the built-in fields in their order, then the own fields. */
export function defaultLayout(defs: TicketFieldDefinition[]): FormLayout {
  const own = defs
    .filter((d) => d.is_active)
    .sort((a, b) => a.position - b.position)
    .map((d) => customKey(d.id))
  return { sections: [{ id: 'main', title: '', items: [...BUILTIN_FIELDS, ...own].map(newItem) }], hidden: [] }
}

/** The layout saved for this type, else the one for all types, else none. */
export function pickLayout(layouts: StoredLayout[], category: string): FormLayout | null {
  return (
    layouts.find((l) => l.category === category)?.layout ?? layouts.find((l) => l.category === '')?.layout ?? null
  )
}

/** What the form shows for `category`; '' = every own field, as the designer shows for all types. */
export function resolveLayout(
  layout: FormLayout | null,
  defs: TicketFieldDefinition[],
  category: string,
): FormLayout {
  const own = defs
    .filter(
      (d) =>
        d.is_active &&
        (category === '' || d.applies_to_categories.length === 0 || d.applies_to_categories.includes(category)),
    )
    .sort((a, b) => a.position - b.position)
  if (!layout) return defaultLayout(own)

  const known = new Set<string>([...BUILTIN_FIELDS, ...own.map((d) => customKey(d.id))])
  const placed = new Set<string>()
  const sections = layout.sections.map((s) => ({
    ...s,
    items: s.items.filter((i) => {
      if (!known.has(i.key) || placed.has(i.key)) return false
      placed.add(i.key)
      return true
    }),
  }))
  const hidden = [...new Set(layout.hidden)].filter((k) => known.has(k) && !placed.has(k) && !isLocked(k))
  const missing = [...known].filter((k) => !placed.has(k) && !hidden.includes(k)).map(newItem)
  if (missing.length > 0) {
    const last = sections[sections.length - 1]
    if (last) last.items = [...last.items, ...missing]
    else sections.push({ id: 'main', title: '', items: missing })
  }
  return { sections, hidden }
}

/** A layout from outside, checked and cut down to what we store; null when it is not one. */
export function parseLayout(raw: unknown): FormLayout | null {
  if (!raw || typeof raw !== 'object') return null
  const { sections, hidden } = raw as { sections?: unknown; hidden?: unknown }
  if (!Array.isArray(sections) || sections.length === 0 || sections.length > MAX_SECTIONS) return null
  if (!Array.isArray(hidden) || hidden.length > MAX_ITEMS) return null
  const validKey = (k: unknown): k is string => typeof k === 'string' && (isBuiltin(k) || KEY.test(k))
  if (!hidden.every((k) => validKey(k) && !isLocked(k))) return null

  const seen = new Set<string>(hidden as string[])
  const out: LayoutSection[] = []
  for (const s of sections as Partial<LayoutSection>[]) {
    if (!s || typeof s.id !== 'string' || !s.id || s.id.length > 64) return null
    if (typeof s.title !== 'string' || s.title.length > MAX_SECTION_TITLE || !Array.isArray(s.items)) return null
    const items: LayoutItem[] = []
    for (const i of s.items as Partial<LayoutItem>[]) {
      if (!i || !validKey(i.key) || seen.has(i.key) || (i.width !== 'half' && i.width !== 'full')) return null
      seen.add(i.key)
      items.push({
        key: i.key,
        width: i.width,
        ...(i.required === true && canRequire(i.key) ? { required: true } : {}),
      })
    }
    out.push({ id: s.id, title: s.title.trim(), items })
  }
  if (seen.size > MAX_ITEMS || !LOCKED_FIELDS.every((k) => seen.has(k))) return null
  return { sections: out, hidden: [...(hidden as string[])] }
}

// ---- Editing ---------------------------------------------------------------

export function findItem(layout: FormLayout, key: string): { section: number; index: number; item: LayoutItem } | null {
  for (let section = 0; section < layout.sections.length; section++) {
    const index = layout.sections[section].items.findIndex((i) => i.key === key)
    if (index >= 0) return { section, index, item: layout.sections[section].items[index] }
  }
  return null
}

function lift(layout: FormLayout, key: string): FormLayout {
  return {
    sections: layout.sections.map((s) => ({ ...s, items: s.items.filter((i) => i.key !== key) })),
    hidden: layout.hidden.filter((k) => k !== key),
  }
}

/** Puts a field (from the form or from the hidden ones) before `beforeKey` in a section, or at its end. */
export function placeItem(layout: FormLayout, key: string, sectionId: string, beforeKey?: string | null): FormLayout {
  if (beforeKey === key || !layout.sections.some((s) => s.id === sectionId)) return layout
  const item = findItem(layout, key)?.item ?? newItem(key)
  const without = lift(layout, key)
  return {
    ...without,
    sections: without.sections.map((s) => {
      if (s.id !== sectionId) return s
      const at = beforeKey ? s.items.findIndex((i) => i.key === beforeKey) : -1
      const index = at < 0 ? s.items.length : at
      return { ...s, items: [...s.items.slice(0, index), item, ...s.items.slice(index)] }
    }),
  }
}

/** The rows a section shows on a wide screen: a full-width field alone, half-width ones in twos. */
function toRows(items: LayoutItem[]): LayoutItem[][] {
  const rows: LayoutItem[][] = []
  for (const item of items) {
    const last = rows[rows.length - 1]
    if (item.width === 'half' && last?.length === 1 && last[0].width === 'half') last.push(item)
    else rows.push([item])
  }
  return rows
}

/** Back to one list. A half-width field alone above a pair would pull the pair apart, so it takes its whole row. */
function fromRows(rows: LayoutItem[][]): LayoutItem[] {
  const out: LayoutItem[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const next = rows[i + 1]
    if (row.length === 1 && row[0].width === 'half' && next?.[0].width === 'half') {
      if (next.length === 1) {
        out.push(row[0], next[0])
        i++
      } else out.push({ ...row[0], width: 'full' })
    } else out.push(...row)
  }
  return out
}

/** Puts a field on the same row as another, both half width. A third field on that row moves to the row below. */
export function placeBeside(layout: FormLayout, key: string, besideKey: string, side: 'left' | 'right'): FormLayout {
  const to = findItem(layout, besideKey)
  if (!to || key === besideKey) return layout
  const item: LayoutItem = { ...(findItem(layout, key)?.item ?? newItem(key)), width: 'half' }
  const beside: LayoutItem = { ...to.item, width: 'half' }
  const pair = side === 'left' ? [item, beside] : [beside, item]
  const without = lift(layout, key)
  return {
    ...without,
    sections: layout.sections.map((s, n) => {
      if (!s.items.some((i) => i.key === key || i.key === besideKey)) return s
      // Rows as they stood before the move, so the other rows stay as they are.
      const rows = toRows(s.items)
        .map((row) => row.filter((i) => i.key !== key))
        .filter((row) => row.length > 0)
        .flatMap((row) => {
          if (n !== to.section || !row.some((i) => i.key === besideKey)) return [row]
          const third = row.filter((i) => i.key !== besideKey)
          return third.length > 0 ? [pair, third] : [pair]
        })
      return { ...s, items: fromRows(rows) }
    }),
  }
}

export function removeItem(layout: FormLayout, key: string): FormLayout {
  if (isLocked(key)) return layout
  const without = lift(layout, key)
  return { ...without, hidden: [...without.hidden, key] }
}

/** One place earlier or later, crossing into the next section at the ends. */
export function stepItem(layout: FormLayout, key: string, dir: -1 | 1): FormLayout {
  const at = findItem(layout, key)
  if (!at) return layout
  const items = layout.sections[at.section].items
  const sectionId = layout.sections[at.section].id
  const to = at.index + dir
  if (to >= 0 && to < items.length) {
    return placeItem(layout, key, sectionId, dir < 0 ? items[to].key : items[to + 1]?.key)
  }
  const next = layout.sections[at.section + dir]
  if (!next) return layout
  return placeItem(layout, key, next.id, dir < 0 ? null : next.items[0]?.key)
}

export function updateItem(layout: FormLayout, key: string, patch: Partial<Omit<LayoutItem, 'key'>>): FormLayout {
  return {
    ...layout,
    sections: layout.sections.map((s) => ({
      ...s,
      items: s.items.map((i) => (i.key === key ? { ...i, ...patch } : i)),
    })),
  }
}

// ---- Filling in ------------------------------------------------------------

export type BuiltinValues = Partial<Record<BuiltinField, string | null | unknown[]>>

/** Keys of required fields on this form with nothing in them. `layout` must be resolved for the ticket's type. */
export function missingRequired(
  layout: FormLayout,
  defs: TicketFieldDefinition[],
  builtins: BuiltinValues,
  values: TicketCustomValues,
  /** Fields this form cannot show (Team in a workspace without teams). */
  unavailable: readonly string[] = [],
): string[] {
  const byId = new Map(defs.map((d) => [d.id, d]))
  return layout.sections
    .flatMap((s) => s.items)
    .filter((i) => {
      if (unavailable.includes(i.key)) return false
      const id = customId(i.key)
      if (id) return !!byId.get(id)?.is_required && isEmptyValue(values[id])
      if (!i.required || !canRequire(i.key)) return false
      const v = builtins[i.key as BuiltinField]
      return !v || (typeof v === 'string' ? v.trim() === '' : v.length === 0)
    })
    .map((i) => i.key)
}
