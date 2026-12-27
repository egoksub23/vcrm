# Halo nightly backup

`scripts/halo-backup.sh` backs up the database, the uploaded files and `.env.local` every night, encrypted, and removes
backups older than 30 days (or fewer, set on the screen). Platform operators see and manage them in **Settings > Backups**. It works beside Hostinger's own backups: those bring back the whole server, this brings back Halo.

| | Hostinger | This |
|---|---|---|
| Kept | 2 newest daily, 2 newest weekly | Every night for 30 days |
| Brings back | The whole server | Halo's database and files |
| Survives losing the server | Yes | Only with a second copy (below) |

## Set up, once

```bash
apt install -y restic
cd /opt/wacrm && bash scripts/halo-backup.sh setup
bash scripts/halo-backup.sh run
bash scripts/halo-backup.sh verify
```

`run` ends with `backup ok`; `verify` ends with counts of workspaces, contacts and messages. Then copy the password in
`/etc/halo-backup.pass` to a password manager. **Without it no backup can be opened, and it is lost with the server.**

Then two cron lines. They need migration 260 and a Halo build that has the screen. The command also takes out the older nightly
`run` line, which would back up twice:

```bash
( crontab -l 2>/dev/null | grep -v halo-backup.sh; echo '* * * * * bash /opt/wacrm/scripts/halo-backup.sh agent >> /var/log/halo-backup.log 2>&1'; echo '10 * * * * bash /opt/wacrm/scripts/halo-backup.sh alert >> /var/log/halo-backup.log 2>&1' ) | crontab -
```

- `agent`, every minute: makes the nightly backup at the time set on the screen (02:30 Malaysia time at first) and does what was asked there.
- `alert`, hourly: has Halo email the platform operators. It needs `RESEND_API_KEY`; the screen says so when email is not set up.

## The screen

Settings > Backups, for platform operators only; a workspace owner cannot see it. It shows the last backup, the last restore check, what
each backup holds and which workspaces are in it, and lets an operator back up now, check a backup, remove one, keep only the newest few,
and set the time, the days (7 to 30) and the emails.

- The app never touches the backups. It writes a request in the database and `agent` does it within a minute.
- One backup holds every workspace. There is no backup per workspace, and restoring one workspace is not built.
- The newest backup cannot be removed. Removing any other is permanent, for every workspace.
- Backups cannot be opened, downloaded or restored from the screen.
- Shorter days apply after the next backup succeeds.

## Checking

- Last result: the screen, or `tail -2 /var/log/halo-backup.log`.
- Emails go out when a backup or check fails, and once a day while there has been no backup for 26 hours. They come from Halo itself, so if
  the whole server or Halo is down, nothing is sent.
- What exists: `bash scripts/halo-backup.sh list`
- The newest backup is checked every Sunday after the nightly run: it is loaded into a throwaway database. By hand: `bash scripts/halo-backup.sh verify`.

Old backups are removed only after a new one succeeds. If the nightly job stops, old ones stay past 30 days.

## Getting something back

One file or a look inside, nothing live changes: `bash scripts/halo-backup.sh extract <id> /root/halo-look`. Delete the folder afterwards.

Everything: `bash scripts/halo-backup.sh restore <id>`. It asks first, loads the backup beside the live database, swaps
them, puts back missing files and keeps the old database under another name. It then lists people who were erased after the
backup: **erase them again**, then remove the old database with the command it prints.

## Privacy

Hostinger copies the whole server, including this backup folder. Deleted data can stay here for 30 days, and in a
Hostinger copy for about two weeks more, so about 44 days in all. The privacy page must not promise less than that.

## A second copy

Set `OFFSITE_REPOSITORY` in the `agent` cron line to any place restic can write (S3, SFTP), after `restic init` there with the
same password file. It is encrypted before it leaves the server and follows the same number of days. Not tested yet.
