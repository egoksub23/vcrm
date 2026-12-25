'use client';

import { useTranslations } from 'next-intl';

import type { MetaErrorDetails } from '@/lib/whatsapp/number-status';

/** Step, code and trace id of a failed Meta call, small enough to ignore and exact enough to quote (issue #505). */
export function WhatsAppMetaError({ meta }: { meta: MetaErrorDetails }) {
  const t = useTranslations('Settings.whatsapp');
  return (
    <div className="mt-2 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground break-all">
      <p>
        {t('metaErrorStep')}: <code>{meta.step}</code>
        {meta.code !== null && meta.code !== undefined && (
          <>
            {' · '}
            {t('metaErrorCode')}: <code>{meta.code}{meta.subcode ? `/${meta.subcode}` : ''}</code>
          </>
        )}
        {meta.fbtrace_id && (
          <>
            {' · '}
            {t('metaErrorTrace')}: <code>{meta.fbtrace_id}</code>
          </>
        )}
      </p>
      {meta.message && <p>{t('metaErrorMessage')}: {meta.message}</p>}
      <p>{t('metaErrorDetailsHint')}</p>
    </div>
  );
}
