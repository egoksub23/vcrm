import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import en from '../../../../messages/en.json';
import ko from '../../../../messages/ko.json';
import ms from '../../../../messages/ms.json';
import zh from '../../../../messages/zh.json';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { WhatsAppManualForm, WhatsAppSetupSteps } from './whatsapp-manual-form';
import { WhatsAppNumbersList, type WhatsAppNumber } from './whatsapp-numbers-list';

const all = { en, ms, zh, ko } as const;
const live: WhatsAppNumber = {
  id: 'a', phone_number_id: '111', display_name: 'Vircle Care', phone_number: '+60 11-1111 1111',
  is_primary: true, status: 'connected', enabled: true, registered_at: '2026-01-01', last_registration_error: null,
};

describe.each(['en', 'ms', 'zh', 'ko'] as const)('WhatsApp connection screens (%s)', (locale) => {
  const words = all[locale].Settings.whatsapp;
  const render = (node: React.ReactNode) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale={locale} timeZone="UTC" messages={all[locale] as never} onError={(e) => { throw e; }}>
        {node}
      </NextIntlClientProvider>,
    ).replace(/&#x27;/g, "'").replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const list = (numbers: WhatsAppNumber[], canManage = true) =>
    render(<WhatsAppNumbersList numbers={numbers} canManage={canManage} onOpen={() => {}} onAdd={() => {}} />);

  it('gives each number one status and names the primary only when there is a choice', () => {
    const out = list([live, { ...live, id: 'b', is_primary: false, enabled: false }, { ...live, id: 'c', is_primary: false, last_registration_error: 'x' }]);
    expect([...out.matchAll(/data-status="(\w+)"/g)].map((m) => m[1])).toEqual(['live', 'paused', 'attention']);
    expect(out).toContain(words.numbers.status.attention);
    expect(out).toContain(`>${words.numbers.primary}<`);
    expect(list([live])).not.toContain(`>${words.numbers.primary}<`);
  });

  it('offers Add number only to someone who may connect one', () => {
    expect(list([])).toContain(words.numbers.emptyTitle);
    expect(list([])).toContain(words.numbers.add);
    expect(list([live], false)).not.toContain(words.numbers.add);
  });

  it('never prints the stored token, and keeps the webhook details closed', () => {
    const out = render(
      <WhatsAppManualForm onSaved={() => {}} number={{ id: 'a', user_id: 'u', phone_number_id: '111', access_token: 'SECRET', verify_token: 'ALSO-SECRET', status: 'connected' }} />,
    );
    expect(out).not.toContain('SECRET');
    expect(out).toContain('value="111"');
    expect(out).toContain(words.accessTokenKeep);
    expect(out).toContain('/api/whatsapp/webhook');
    expect(out).not.toMatch(/<details[^>]* open/);
    expect(render(<WhatsAppSetupSteps />)).toContain(words.step4);
  });
});
