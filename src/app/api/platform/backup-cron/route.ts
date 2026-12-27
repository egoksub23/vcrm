import { CRON_INTERVALS, cronRoute } from '@/lib/cron/guard'
import { isResendConfigured, sendEmail } from '@/lib/email/resend'
import { buildBackupAlertEmail, type BackupAlertsDue } from '@/lib/platform/backups'
import { createAdminPgDb } from '@/lib/postgres/db'

/**
 * Hourly: email the platform operators when a nightly backup or the weekly restore
 * check failed, or when the newest backup is over 26 hours old (the server's backup
 * job stopped, so nothing recorded a failure). Each failure is emailed once, an
 * overdue backup once a day. An email that cannot be sent is tried again next hour.
 *
 * Auth: `AUTOMATION_CRON_SECRET` / `x-cron-secret`, like the other jobs. Called by
 * `scripts/halo-backup.sh alert`, see docs/halo-backup.md.
 */
export const GET = cronRoute('backup-alerts', CRON_INTERVALS['backup-alerts'], async () => {
  const db = createAdminPgDb()
  const { data, error } = await db.rpc('backup_alerts_due')
  if (error) return { status: 500, body: { error: error.message } }
  const due = data as BackupAlertsDue
  if (due.failures.length === 0 && !due.overdue) return { body: { sent: 0 } }
  if (!isResendConfigured()) return { status: 500, body: { error: 'email is not set up on this server' } }

  const base = (process.env.NEXT_PUBLIC_SITE_URL || 'https://halo.vircle.tech').replace(/\/$/, '')
  const mail = buildBackupAlertEmail(due, `${base}/settings?tab=backups`)
  let sent = 0
  for (const to of due.recipients) {
    try {
      await sendEmail({ to, ...mail })
      sent += 1
    } catch (err) {
      console.error('[backup-cron] email failed:', err instanceof Error ? err.message : err)
    }
  }
  if (sent === 0) return { status: 500, body: { error: 'no email could be sent' } }
  const { error: markError } = await db.rpc('backup_alerts_sent', { p_ids: due.failures.map((f) => f.id), p_overdue: due.overdue })
  if (markError) return { status: 500, body: { error: markError.message, sent } }
  return { body: { sent, failures: due.failures.length, overdue: due.overdue } }
})
