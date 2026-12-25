import { describe, expect, it } from 'vitest'

import { numberNames, numberProblem, numberStatus, type NumberState } from './number-status'

const live: NumberState = { status: 'connected', enabled: true, registered_at: '2026-01-01', last_registration_error: null }
const ok = { connected: true, waba_subscription: { checked: true, subscribed: true } }

describe('number status', () => {
  it('separates live, connected elsewhere, paused and broken', () => {
    expect(numberStatus(live)).toBe('live')
    expect(numberStatus({ ...live, registered_at: null })).toBe('connected')
    expect(numberStatus({ ...live, enabled: false })).toBe('paused')
    expect(numberStatus({ ...live, status: 'disconnected' })).toBe('attention')
    expect(numberStatus({ ...live, last_registration_error: 'PIN' })).toBe('attention')
  })

  it('lets a failed check overrule what was saved, but not a check that could not run', () => {
    expect(numberStatus(live, { connected: false, reason: 'meta_api_error' })).toBe('attention')
    expect(numberStatus(live, { connected: true, waba_subscription: { checked: true, subscribed: false } })).toBe('attention')
    expect(numberStatus(live, { connected: false, reason: 'db_error' })).toBe('live')
    expect(numberStatus({ ...live, enabled: false }, { connected: false, reason: 'meta_api_error' })).toBe('paused')
  })

  it('shows the phone Meta reports when none was saved, never the id if it can help it', () => {
    const bare = { phone_number_id: '143', display_name: null, phone_number: null }
    expect(numberNames(bare)).toEqual({ name: '143', phone: null })
    expect(numberNames(bare, { ...ok, phone_info: { display_phone_number: '+60 1' } })).toEqual({ name: '+60 1', phone: null })
    expect(numberNames(bare, { ...ok, phone_info: { display_phone_number: '+60 1', verified_name: 'Care' } })).toEqual({ name: 'Care', phone: '+60 1' })
  })

  it('names the first thing to fix', () => {
    const failed = { ...live, last_registration_error: 'PIN' }
    expect(numberProblem(live, null)).toBeNull()
    expect(numberProblem(live, ok)).toBeNull()
    // Registered outside Halo is not a fault.
    expect(numberProblem({ ...live, registered_at: null }, ok)).toBeNull()
    expect(numberProblem(failed, ok)).toBe('registration')
    // A dead token comes before everything it blocks.
    expect(numberProblem(failed, { connected: false, reason: 'token_corrupted' })).toBe('access')
    expect(numberProblem(live, { connected: false, reason: 'meta_api_error' })).toBe('access')
    // Halo's own error is not blamed on the token.
    expect(numberProblem(live, { connected: false, reason: 'db_error' })).toBe('unchecked')
    expect(numberProblem(live, { connected: true, waba_subscription: { checked: true, subscribed: false } })).toBe('subscription')
    expect(numberProblem(live, { connected: true, waba_subscription: { checked: true, subscribed: null } })).toBeNull()
  })
})
