import { describe, expect, it } from 'vitest'
import type { TicketFieldDefinition } from '@/types'
import {
  BUILTIN_FIELDS,
  customKey,
  defaultLayout,
  missingRequired,
  parseLayout,
  pickLayout,
  placeBeside,
  placeItem,
  removeItem,
  resolveLayout,
  stepItem,
  type FormLayout,
} from './form-layout'

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const def = (n: number, over: Partial<TicketFieldDefinition> = {}): TicketFieldDefinition => ({
  id: id(n), account_id: 'a', label: `F${n}`, field_type: 'text', options: [], is_required: false,
  applies_to_categories: [], position: n, is_active: true, created_at: '', updated_at: '', ...over,
})
const keys = (l: FormLayout) => l.sections.map((s) => s.items.map((i) => i.key))
const two = (): FormLayout => ({
  sections: [
    { id: 'a', title: 'A', items: [{ key: 'type', width: 'half' }, { key: 'customer', width: 'half' }] },
    { id: 'b', title: 'B', items: [{ key: 'summary', width: 'full' }] },
  ],
  hidden: ['description', 'assignee', 'team', 'priority', 'due_date', 'labels', 'attachments'],
})

describe('resolveLayout', () => {
  it('is the original form when nothing is saved', () => {
    expect(keys(resolveLayout(null, [def(2), def(1)], 'general'))).toEqual([[...BUILTIN_FIELDS, customKey(id(1)), customKey(id(2))]])
  })
  it('ignores a deleted or archived field and adds a new one at the end', () => {
    const layout = two()
    layout.sections[0].items.push({ key: customKey(id(8)), width: 'full' }, { key: customKey(id(1)), width: 'full' })
    expect(keys(resolveLayout(layout, [def(1, { is_active: false }), def(2)], ''))).toEqual([
      ['type', 'customer'],
      ['summary', customKey(id(2))],
    ])
  })
  it('keeps a hidden field hidden', () => {
    const layout = removeItem(placeItem(two(), customKey(id(1)), 'a'), customKey(id(1)))
    expect(keys(resolveLayout(layout, [def(1)], 'general'))).toEqual([['type', 'customer'], ['summary']])
  })
  it('shows a field only on its own types, and every field to the designer', () => {
    const defs = [def(1, { applies_to_categories: ['refund'] })]
    const has = (c: string) => keys(resolveLayout(null, defs, c)).flat().includes(customKey(id(1)))
    expect([has('refund'), has('general'), has('')]).toEqual([true, false, true])
  })
  it('brings back a locked field a layout lost', () => {
    const layout = two()
    layout.sections[1].items = []
    expect(keys(resolveLayout(layout, [], 'general')).flat()).toContain('summary')
  })
})

describe('pickLayout', () => {
  it('prefers the type, then all types, then none', () => {
    const all = two()
    const billing = two()
    expect(pickLayout([{ category: '', layout: all }, { category: 'billing', layout: billing }], 'billing')).toBe(billing)
    expect(pickLayout([{ category: '', layout: all }], 'billing')).toBe(all)
    expect(pickLayout([], 'billing')).toBeNull()
  })
})

describe('editing', () => {
  it('drops a field before another, in any section', () => {
    expect(keys(placeItem(two(), 'customer', 'b', 'summary'))).toEqual([['type'], ['customer', 'summary']])
  })
  it('leaves the form alone when a field is dropped on itself', () => {
    const l = two()
    expect(placeItem(l, 'type', 'a', 'type')).toBe(l)
  })
  it('steps within a section and across its edge', () => {
    expect(keys(stepItem(two(), 'type', 1))).toEqual([['customer', 'type'], ['summary']])
    expect(keys(stepItem(two(), 'customer', 1))).toEqual([['type'], ['customer', 'summary']])
    expect(keys(stepItem(two(), 'summary', -1))).toEqual([['type', 'customer', 'summary'], []])
    expect(keys(stepItem(two(), 'type', -1))).toEqual(keys(two()))
  })
  it('never removes a locked field, and can put a removed one back', () => {
    expect(removeItem(two(), 'summary')).toEqual(two())
    const back = placeItem(two(), 'labels', 'b')
    expect(back.hidden).not.toContain('labels')
    expect(keys(back)[1]).toEqual(['summary', 'labels'])
  })
})

describe('placeBeside', () => {
  /** 'a' is full width, 'a/' is half. Built-in keys only, so a layout reads as one line. */
  const form = (...items: string[]): FormLayout => ({
    sections: [{ id: 'a', title: '', items: items.map((i) => ({ key: i.replace('/', ''), width: i.endsWith('/') ? 'half' : 'full' })) }],
    hidden: ['labels'],
  })
  const show = (l: FormLayout) => l.sections.map((s) => s.items.map((i) => i.key + (i.width === 'half' ? '/' : '')).join(' '))

  it('puts two full-width fields on one row, on the side asked for', () => {
    expect(show(placeBeside(form('type', 'customer', 'summary'), 'summary', 'type', 'right'))).toEqual(['type/ summary/ customer'])
    expect(show(placeBeside(form('type', 'customer', 'summary'), 'summary', 'type', 'left'))).toEqual(['summary/ type/ customer'])
  })
  it('fills the empty half of a row', () => {
    expect(show(placeBeside(form('type/', 'customer', 'summary'), 'summary', 'type', 'right'))).toEqual(['type/ summary/ customer'])
  })
  it('swaps the two fields of a row', () => {
    expect(show(placeBeside(form('type/', 'customer/'), 'customer', 'type', 'left'))).toEqual(['customer/ type/'])
    expect(show(placeBeside(form('type/', 'customer/'), 'type', 'customer', 'right'))).toEqual(['customer/ type/'])
  })
  it('moves the third field of a full row to the row below', () => {
    expect(show(placeBeside(form('type/', 'customer/', 'summary'), 'summary', 'type', 'right'))).toEqual(['type/ summary/ customer/'])
  })
  it('pairs the two fields left over when fields trade rows', () => {
    expect(show(placeBeside(form('type/', 'customer/', 'team/', 'priority/'), 'team', 'type', 'right'))).toEqual([
      'type/ team/ customer/ priority/',
    ])
  })
  it('keeps the new pair together after a lone half-width field', () => {
    expect(show(placeBeside(form('type/', 'customer', 'summary'), 'summary', 'customer', 'right'))).toEqual(['type customer/ summary/'])
  })
  it('does not break up the pairs below', () => {
    expect(show(placeBeside(form('type/', 'customer/', 'team/', 'priority/', 'summary'), 'summary', 'type', 'right'))).toEqual([
      'type/ summary/ customer team/ priority/',
    ])
  })
  it('works from another section and from the fields off the form, and keeps "required"', () => {
    const l = two()
    l.sections[1].items[0].required = true
    const moved = placeBeside(l, 'summary', 'type', 'left')
    expect(keys(moved)).toEqual([['summary', 'type', 'customer'], []])
    expect(moved.sections[0].items[0].required).toBe(true)
    const back = placeBeside(form('type', 'customer'), 'labels', 'customer', 'left')
    expect(show(back)).toEqual(['type labels/ customer/'])
    expect(back.hidden).toEqual([])
  })
  it('leaves the form alone when dropped on itself or on a field that is not there', () => {
    const l = form('type', 'customer')
    expect(placeBeside(l, 'type', 'type', 'left')).toBe(l)
    expect(placeBeside(l, 'type', 'labels', 'left')).toBe(l)
  })
})

describe('parseLayout', () => {
  it('accepts what the designer makes', () => {
    const l = resolveLayout(null, [def(1)], '')
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l)
  })
  it.each([
    ['nothing', null],
    ['no sections', { sections: [], hidden: [] }],
    ['an unknown field', { ...two(), hidden: ['password'] }],
    ['a hidden Summary', { sections: [two().sections[0]], hidden: ['summary'] }],
    ['a missing Summary', { sections: [two().sections[0]], hidden: [] }],
    ['a field twice', { ...two(), hidden: ['labels'], sections: [...two().sections, { id: 'c', title: '', items: [{ key: 'type', width: 'half' }] }] }],
  ])('refuses %s', (_name, raw) => expect(parseLayout(raw)).toBeNull())
  it('ignores "required" where it means nothing', () => {
    const l = two()
    l.sections[0].items[0].required = true
    expect(parseLayout(l)!.sections[0].items[0]).toEqual({ key: 'type', width: 'half' })
  })
})

describe('missingRequired', () => {
  const layout = (): FormLayout => {
    const l = defaultLayout([def(1)])
    for (const i of l.sections[0].items) if (i.key === 'team' || i.key === 'labels' || i.key === 'description') i.required = true
    return l
  }
  const defs = [def(1, { is_required: true })]
  it('names every empty required field', () => {
    expect(missingRequired(layout(), defs, { description: '  ', labels: [] }, {})).toEqual(['description', 'team', 'labels', customKey(id(1))])
  })
  it('does not ask for a field that is hidden or cannot be shown', () => {
    const l = removeItem(removeItem(layout(), customKey(id(1))), 'labels')
    expect(missingRequired(l, defs, { description: 'x' }, {}, ['team'])).toEqual([])
  })
})
