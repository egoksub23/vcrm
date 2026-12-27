import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import en from '../../../../messages/en.json';
import ko from '../../../../messages/ko.json';
import ms from '../../../../messages/ms.json';
import zh from '../../../../messages/zh.json';
import type { BackupOverview, BackupRequest } from '@/lib/platform/backups';
import { BackupsView } from './backups-view';

const messagesFor = { en, ko, ms, zh } as const;
const NOW = Date.parse('2026-12-28T04:00:00Z');
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

const request = (over: Partial<BackupRequest>): BackupRequest => ({
  id: 'r', kind: 'scheduled', snapshot_id: null, keep_count: null, status: 'ok', message: null,
  requested_at: '2026-12-27T18:30:00Z', started_at: null, finished_at: '2026-12-27T18:31:00Z', requested_by: null, ...over,
});

const base: BackupOverview = {
  settings: { run_at: '02:30', timezone: 'Asia/Kuala_Lumpur', keep_days: 30, alerts_enabled: true, agent_seen_at: '2026-12-28T03:59:30Z', store_mb: 92 },
  snapshots: [
    { id: B, taken_at: '2026-12-27T18:30:00Z', kind: 'scheduled', facts: { workspaces: 2, contacts: 136, conversations: 135, messages: 1821 }, checked_at: null, check_ok: null },
    { id: A, taken_at: '2026-12-27T02:39:33Z', kind: null, facts: null, checked_at: null, check_ok: null },
  ],
  requests: [request({})],
  workspaces: [
    { id: 'w1', name: 'Alpha', backups: 1, newest: '2026-12-27T18:30:00Z', oldest: '2026-12-27T18:30:00Z' },
    { id: 'w2', name: 'Beta', backups: 0, newest: null, oldest: null },
  ],
  email_ready: true,
};

function render(data: BackupOverview, locale: keyof typeof messagesFor = 'en') {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messagesFor[locale] as never} timeZone="UTC" onError={(e) => { throw e; }}>
      <BackupsView data={data} sending={false} stale={false} onAsk={() => {}} onSave={() => {}} now={NOW} />
    </NextIntlClientProvider>,
  );
}

describe('BackupsView', () => {
  it('shows times in Malaysia time whatever the browser or workspace uses', () => {
    expect(render(base)).toContain('Dec 28, 2026, 2:30');
  });

  it('says what a backup holds, or that it is not known', () => {
    const html = render(base);
    expect(html).toContain('2 workspaces, 136 contacts, 1,821 messages');
    expect(html).toContain('Check it to see what it holds');
    expect(html).toContain('In 1 backup, newest');
    expect(html).toContain('Not in a checked or recorded backup yet');
  });

  it('offers no way to remove the newest backup, and none to restore', () => {
    const html = render(base);
    expect(html.match(/aria-label="Remove the backup from/g)).toHaveLength(1);
    expect(html).toContain('Newest, always kept');
    expect(html).not.toMatch(/<button[^>]*>[^<]*Restore/);
  });

  it('is quiet when all is well', () => {
    expect(render(base)).not.toContain('role="alert"');
  });

  it('warns about a silent server job, a missed night and a failed backup with its reason', () => {
    expect(render({ ...base, settings: { ...base.settings, agent_seen_at: null } })).toContain('is not set up yet');
    expect(render({ ...base, settings: { ...base.settings, agent_seen_at: '2026-12-28T03:00:00Z' } })).toContain('has been silent since');
    expect(render({ ...base, snapshots: [{ ...base.snapshots[1], taken_at: '2026-12-26T18:30:00Z' }] })).toContain('There has been no new backup since');
    expect(render({ ...base, requests: [request({ status: 'failed', message: 'only 90 MB free' })] })).toContain('The last backup failed: only 90 MB free');
  });

  it('says so when this server cannot send the emails', () => {
    expect(render({ ...base, email_ready: false })).toContain('cannot send email yet');
  });

  it('works with nothing yet', () => {
    const html = render({ ...base, snapshots: [], requests: [], workspaces: [] });
    expect(html).toContain('No backups yet.');
    expect(html).toContain('Nothing yet.');
  });

  it.each(['ko', 'ms', 'zh'] as const)('has every word in %s', (locale) => {
    const all = (['scheduled', 'manual', 'check', 'remove', 'keep_newest'] as const).flatMap((kind, i) =>
      (['queued', 'running', 'ok', 'failed'] as const).map((status) => request({ id: `${kind}${status}`, kind, status, keep_count: i, message: 'x', snapshot_id: A })));
    expect(render({ ...base, requests: all }, locale)).toContain(messagesFor[locale].Backups.storedTitle);
  });
});
