import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

import en from '../../../messages/en.json';

// The Overview is what opens when someone clicks Settings: a card that points
// at a section which no longer exists takes the whole page down.
vi.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ user: null, profile: null, accountId: null, accountRole: 'admin', defaultCurrency: 'MYR', currencies: [], capabilities: new Set() }),
  useCapability: () => true,
}));
vi.mock('@/hooks/use-theme', () => ({ useTheme: () => ({ mode: 'light', theme: 'violet' }) }));

import { SettingsOverview } from './settings-overview';
import { resolveChatView, resolveSection } from './settings-sections';

describe('Settings overview', () => {
  it('draws, with the cards that now live in Chat settings', () => {
    const out = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en as never}>
        <SettingsOverview onSelect={() => {}} />
      </NextIntlClientProvider>,
    );
    for (const key of ['tags', 'labels', 'fields'] as const) expect(out).toContain(en.Settings.sections[key]);
  });

  it('opens the right Chat settings tab from new and old links', () => {
    expect(resolveChatView('chat', 'labels')).toBe('labels');
    expect(resolveChatView('chat', 'connection')).toBe('quick-replies');
    for (const tab of ['quick-replies', 'tags', 'labels', 'fields']) {
      expect(resolveSection(tab)).toBe('chat');
      expect(resolveChatView(tab, null)).toBe(tab);
    }
    expect(resolveChatView('custom-fields', null)).toBe('fields');
  });
});
