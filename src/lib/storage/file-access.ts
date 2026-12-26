// ============================================================
// Which stored files a signed-in person may open or sign by address.
//
// Everything not named here is refused, so a new bucket stays closed until
// someone decides who may read it.
//
// Platform operators get no exception: support access (migration 154) shows
// diagnostics only, never a workspace's files.
// ============================================================

import type { AccountContext } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { PRIVATE_MEDIA_BUCKET, PUBLIC_MEDIA_BUCKET, pathInAccount } from './media-urls'

const FLOW_MEDIA_BUCKET = 'flow-media'

/** Files anyone may open without a login: profile pictures (the chat widget shows them to visitors). */
export const OPEN_BUCKETS: ReadonlySet<string> = new Set(['avatars'])

/**
 * Buckets a member may open by plain address. The others (sembang-files, compliance-files,
 * sign-documents, share-files) have stricter rules than "same workspace": their own routes
 * check them, then stream the bytes or hand out a signed link.
 */
const MEMBER_BUCKETS: ReadonlySet<string> = new Set([PRIVATE_MEDIA_BUCKET, PUBLIC_MEDIA_BUCKET, FLOW_MEDIA_BUCKET])

/** Buckets the browser may upload to through /api/media/upload. */
export const UPLOAD_BUCKETS: ReadonlySet<string> = new Set([...OPEN_BUCKETS, ...MEMBER_BUCKETS, 'sembang-files'])

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** May this person, in the workspace they are in now, open this file? */
export async function memberMayOpen(
  ctx: Pick<AccountContext, 'accountId'>,
  bucket: string,
  path: string,
): Promise<boolean> {
  if (!MEMBER_BUCKETS.has(bucket)) return false
  if (pathInAccount(path, ctx.accountId)) return true
  if (bucket !== FLOW_MEDIA_BUCKET) return false

  // Flow files from before migration 020 sit under the uploader (`<user id>/…`), not the workspace.
  const [uploader, ...rest] = path.split('/')
  if (!UUID.test(uploader) || !pathInAccount([`account-${ctx.accountId}`, ...rest].join('/'), ctx.accountId)) return false
  const { data, error } = await createAdminPgDb()
    .from('profiles')
    .select('user_id')
    .eq('user_id', uploader)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  return !error && !!data
}
