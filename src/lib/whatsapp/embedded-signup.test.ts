import { describe, expect, it } from 'vitest'

import { readSignupMessage } from './embedded-signup'

const FB = 'https://www.facebook.com'
const msg = (event: string, data: unknown) => JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event, data })

describe('readSignupMessage', () => {
  it('reads the chosen account and number', () => {
    expect(readSignupMessage(FB, msg('FINISH', { waba_id: '10', phone_number_id: '20' }))).toEqual({
      kind: 'finished', wabaId: '10', phoneNumberId: '20', onBusinessApp: false,
    })
    // Version 5 lists the account; a WhatsApp Business app number is flagged.
    expect(
      readSignupMessage(FB, msg('FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', { messaging_account_ids: ['11'], phone_number_id: 21 })),
    ).toEqual({ kind: 'finished', wabaId: '11', phoneNumberId: '21', onBusinessApp: true })
  })

  it('tells a cancel from an error', () => {
    expect(readSignupMessage(FB, msg('CANCEL', { current_step: 'PHONE_NUMBER_SETUP' }))).toEqual({ kind: 'cancelled' })
    expect(readSignupMessage(FB, msg('ERROR', { error_message: 'No' }))).toEqual({ kind: 'error', message: 'No' })
    expect(readSignupMessage(FB, msg('CANCEL', { error_message: 'No' }))).toEqual({ kind: 'error', message: 'No' })
  })

  it('ignores other senders and other messages', () => {
    const ok = msg('FINISH', { waba_id: '10', phone_number_id: '20' })
    for (const origin of ['https://evilfacebook.com', 'http://www.facebook.com', 'https://facebook.com.evil.test', 'null', '']) {
      expect(readSignupMessage(origin, ok)).toBeNull()
    }
    for (const raw of ['not json', 'null', '{"type":"other"}', { type: 'WA_EMBEDDED_SIGNUP' }, msg('SOMETHING', {})]) {
      expect(readSignupMessage(FB, raw)).toBeNull()
    }
  })
})
