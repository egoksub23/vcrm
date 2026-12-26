# Halo nightly backup

`scripts/halo-backup.sh` backs up the database, the uploaded files and `.env.local` every night, encrypted, and removes
backups older than 30 days. It works beside Hostinger's own backups: those bring back the whole server, this brings back Halo.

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

Every night at 18:30 server time (02:30 in Malaysia if the server runs on UTC; `date` shows which):

```bash
( crontab -l 2>/dev/null; echo '30 18 * * * bash /opt/wacrm/scripts/halo-backup.sh run >> /var/log/halo-backup.log 2>&1' ) | crontab -
```

## Checking

- Last result: `tail -2 /var/log/halo-backup.log`. Nothing sends an alert when a night fails, so look weekly.
- What exists: `bash scripts/halo-backup.sh list`
- Monthly: `bash scripts/halo-backup.sh verify`. It loads the newest backup into a throwaway database.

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

Set `OFFSITE_REPOSITORY` in the cron line to any place restic can write (S3, SFTP), after `restic init` there with the
same password file. It is encrypted before it leaves the server and follows the same 30 days. Not tested yet.
