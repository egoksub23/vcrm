'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { erasureConfirmed, erasureConfirmText, type ErasurePreview } from '@/lib/contacts/erase-confirm';

interface EraseContactDialogProps {
  /** The deleted contact to erase; null closes the dialog. */
  contact: { id: string; name: string | null; phone: string | null } | null;
  onClose: () => void;
  onErased: (contactId: string) => void;
}

/** Erase a deleted contact for good: shows what goes and what stays, and asks for its number to be typed. */
export function EraseContactDialog({ contact, onClose, onErased }: EraseContactDialogProps) {
  return (
    <Dialog open={contact !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="bg-popover border-border text-popover-foreground sm:max-w-md">
        {contact && <EraseForm key={contact.id} contact={contact} onClose={onClose} onErased={onErased} />}
      </DialogContent>
    </Dialog>
  );
}

function EraseForm({
  contact,
  onClose,
  onErased,
}: {
  contact: NonNullable<EraseContactDialogProps['contact']>;
  onClose: () => void;
  onErased: (contactId: string) => void;
}) {
  const t = useTranslations('Contacts.erase');
  const [preview, setPreview] = useState<ErasurePreview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [typed, setTyped] = useState('');
  const [erasing, setErasing] = useState(false);

  useEffect(() => {
    let live = true;
    fetch(`/api/contacts/${contact.id}/erase`, { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { preview?: ErasurePreview };
        if (!live) return;
        if (res.ok && body.preview) setPreview(body.preview);
        else setLoadFailed(true);
      })
      .catch(() => live && setLoadFailed(true));
    return () => {
      live = false;
    };
  }, [contact.id]);

  async function erase() {
    setErasing(true);
    try {
      const res = await fetch(`/api/contacts/${contact.id}/erase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: typed }),
      });
      const body = (await res.json().catch(() => ({}))) as { filesPending?: boolean };
      if (!res.ok) {
        toast.error(t('failed'));
        return;
      }
      if (body.filesPending) toast.warning(t('doneFilesPending'));
      else toast.success(t('done'));
      onErased(contact.id);
    } catch {
      toast.error(t('failed'));
    } finally {
      setErasing(false);
    }
  }

  const confirmed = erasureConfirmed(typed, contact);
  const mismatch = typed.trim() !== '' && !confirmed;
  const kept = preview
    ? ([
        [preview.deals, 'keepsDeals'],
        [preview.sign_records, 'keepsSign'],
        [preview.compliance_requests, 'keepsCompliance'],
        [preview.articles, 'keepsArticles'],
      ] as const).filter(([count]) => count > 0)
    : [];

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-popover-foreground">
          <AlertTriangle className="size-4 shrink-0 text-destructive" />
          {t('title')}
        </DialogTitle>
        <DialogDescription className="text-muted-foreground">
          {t('description', { name: contact.name || contact.phone || '' })}
        </DialogDescription>
      </DialogHeader>

      {loadFailed ? (
        <p role="alert" className="text-sm text-destructive">
          {t('loadFailed')}
        </p>
      ) : !preview ? (
        <div className="flex justify-center py-4">
          <Loader2 className="size-5 animate-spin text-primary" aria-label={t('loading')} />
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <div>
            <p className="font-medium">{t('goes')}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>{t('goesDetails')}</li>
              <li>{t('goesConversations', { conversations: preview.conversations, messages: preview.messages })}</li>
              <li>{t('goesTickets', { count: preview.tickets })}</li>
              {preview.shares > 0 && <li>{t('goesShares', { count: preview.shares })}</li>}
              {preview.contacts > 1 && <li>{t('goesDuplicates', { count: preview.contacts - 1 })}</li>}
            </ul>
          </div>
          {kept.length > 0 && (
            <div>
              <p className="font-medium">{t('stays')}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                {kept.map(([count, key]) => (
                  <li key={key}>{t(key, { count })}</li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <p className="font-medium">{t('outside')}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
              <li>{t('outsideGeneral')}</li>
              {preview.jira_issues > 0 && <li>{t('outsideJira', { count: preview.jira_issues })}</li>}
              {preview.vircle_chat > 0 && <li>{t('outsideVircleChat')}</li>}
            </ul>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="erase-confirm" className="block">
              {t('typeToConfirm', { text: erasureConfirmText(contact) })}
            </label>
            <Input
              id="erase-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              disabled={erasing}
              aria-describedby={mismatch ? 'erase-confirm-hint' : undefined}
            />
            {mismatch && (
              <p id="erase-confirm-hint" className="text-xs text-muted-foreground">
                {t('confirmMismatch', { text: erasureConfirmText(contact) })}
              </p>
            )}
          </div>
        </div>
      )}

      <DialogFooter className="bg-popover border-border">
        <Button
          variant="outline"
          onClick={onClose}
          disabled={erasing}
          className="border-border text-muted-foreground hover:bg-muted"
        >
          {t('cancel')}
        </Button>
        <Button variant="destructive" onClick={erase} disabled={!preview || erasing || !confirmed}>
          {erasing && <Loader2 className="size-4 animate-spin" />}
          {t('action')}
        </Button>
      </DialogFooter>
    </>
  );
}
