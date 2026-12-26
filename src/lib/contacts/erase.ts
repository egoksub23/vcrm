// ============================================================
// Erase one contact for good (migration 250).
//
//   1. the database  erase_contact(): every row, in one transaction, plus a
//                    contact_erasures record listing the files still to remove
//   2. the files     removed here, then the list on the record is emptied
//
// If step 2 fails (disk, a restart), the record stays open and the hourly
// deletion job finishes it. The person's rows are already gone by then.
// ============================================================

import type { PgDb } from '@/lib/postgres/db'
import type { ErasurePreview } from './erase-confirm'
import { pathInAccount } from '@/lib/storage/media-urls'
import { appStorage } from '@/lib/storage/provider'

export type ErasureOutcome =
  | { ok: true; id: string; counts: ErasurePreview; filesPending: boolean }
  | { ok: false; reason: 'not_deleted' | 'failed' }

interface PendingFile {
  bucket: string
  path: string
}

const NOT_DELETED = 'P0002'
const FILE_BATCH = 200

export async function previewErasure(
  db: PgDb,
  accountId: string,
  contactId: string,
): Promise<{ ok: true; preview: ErasurePreview } | { ok: false; reason: 'not_deleted' | 'failed' }> {
  const { data, error } = await db.rpc('contact_erasure_preview', { p_account: accountId, p_contact: contactId })
  if (error) {
    if (error.code === NOT_DELETED) return { ok: false, reason: 'not_deleted' }
    console.error('[contact erasure] preview failed:', error.message)
    return { ok: false, reason: 'failed' }
  }
  return { ok: true, preview: data as ErasurePreview }
}

function pendingFiles(value: unknown): PendingFile[] {
  const list = typeof value === 'string' ? JSON.parse(value) : value
  if (!Array.isArray(list)) throw new Error('the file list could not be read')
  return list as PendingFile[]
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** Remove the files of one erasure and close its record. Never throws; false means "try again later". */
async function removeErasedFiles(
  db: PgDb,
  row: { id: string; account_id: string; pending_files: unknown },
): Promise<boolean> {
  try {
    const byBucket = new Map<string, Set<string>>()
    let removed = 0
    for (const f of pendingFiles(row.pending_files)) {
      // A path taken from an old link can be percent-encoded; one from a file column is not.
      for (const path of [f.path, decoded(f.path)]) {
        // The database only lists this workspace's folder; never trust that with a delete.
        if (!pathInAccount(path, row.account_id)) throw new Error('a file outside the workspace was listed')
        byBucket.set(f.bucket, (byBucket.get(f.bucket) ?? new Set()).add(path))
      }
    }
    for (const [bucket, set] of byBucket) {
      const paths = [...set]
      for (let i = 0; i < paths.length; i += FILE_BATCH) {
        const batch = paths.slice(i, i + FILE_BATCH)
        const { error } = await appStorage().from(bucket).remove(batch)
        if (error) throw new Error(`remove files from ${bucket}: ${error.message}`)
        removed += batch.length
      }
    }
    const { error } = await db
      .from('contact_erasures')
      .update({ pending_files: [], files_removed: removed, last_error: null, completed_at: new Date().toISOString() })
      .eq('id', row.id)
    if (error) throw new Error(error.message)
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error'
    console.error(`[contact erasure] ${row.id} files not finished:`, message)
    await db.from('contact_erasures').update({ last_error: message.slice(0, 300) }).eq('id', row.id)
    return false
  }
}

export async function eraseContact(
  db: PgDb,
  args: { accountId: string; contactId: string; actorId: string },
): Promise<ErasureOutcome> {
  const { data, error } = await db.rpc('erase_contact', {
    p_account: args.accountId,
    p_contact: args.contactId,
    p_actor: args.actorId,
  })
  if (error) {
    if (error.code === NOT_DELETED) return { ok: false, reason: 'not_deleted' }
    console.error('[contact erasure] erase failed:', error.message)
    return { ok: false, reason: 'failed' }
  }
  const { id, counts } = data as { id: string; counts: ErasurePreview }

  const { data: row } = await db.from('contact_erasures').select('id, account_id, pending_files').eq('id', id).maybeSingle()
  const finished = row ? await removeErasedFiles(db, row) : false
  return { ok: true, id, counts, filesPending: !finished }
}

/** Finish erasures whose files could not be removed at the time (the hourly job). */
export async function finishPendingErasures(db: PgDb, limit = 20): Promise<{ finished: number; failed: number }> {
  const { data, error } = await db
    .from('contact_erasures')
    .select('id, account_id, pending_files')
    .is('completed_at', null)
    .order('erased_at', { ascending: true })
    .limit(limit)
  if (error) {
    console.error('[contact erasure] could not list unfinished erasures:', error.message)
    return { finished: 0, failed: 1 }
  }
  let finished = 0
  let failed = 0
  for (const row of data ?? []) {
    if (await removeErasedFiles(db, row)) finished++
    else failed++
  }
  return { finished, failed }
}
