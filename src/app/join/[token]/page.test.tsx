import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';

import en from '../../../../messages/en.json';

vi.mock('next/navigation', () => ({
  useParams: () => ({ token: 'abc' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {} }),
}));
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
  signIn: () => {},
  signOut: () => {},
}));

import JoinPage from './page';

// Reading a value above its declaration broke every invite link.
it('opens an invite link', () => {
  const out = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={en as never}>
      <JoinPage />
    </NextIntlClientProvider>,
  );
  expect(out).toContain(en.JoinPage.verifying);
});
