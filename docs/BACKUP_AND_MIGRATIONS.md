# Backup and migrations

## What needs backing up

| Data | Location | Backup |
| --- | --- | --- |
| Projects, tracks, sessions, settings, recorded audio | PostgreSQL volume `postgres_data` | `pg_dump`, below |
| Unsaved edits and audio not yet uploaded | Browser localStorage and IndexedDB | Not covered. Save open projects first. |
| Queued jobs | Redis | Not needed |
| Configuration | `.env` | Keep a private copy outside Git |

`docker compose down -v` deletes the database volume.

## Create a backup

Run from the repository root. The dump is written inside the container and then copied out, because redirecting binary output with `>` in Windows PowerShell 5.1 corrupts it.

```powershell
New-Item -ItemType Directory -Force backups | Out-Null
$name = "hum2music-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
docker compose exec -T postgres pg_dump -U hum2music -d hum2music --format=custom --file=/tmp/$name
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
docker compose exec -T postgres pg_restore --list /tmp/$name | Out-Null
if ($LASTEXITCODE -ne 0) { throw "backup is unreadable" }
docker compose cp postgres:/tmp/$name backups/$name
if ($LASTEXITCODE -ne 0) { throw "copy failed" }
docker compose exec -T postgres rm /tmp/$name
(Get-FileHash backups/$name -Algorithm SHA256).Hash | Set-Content backups/$name.sha256
```

On Linux or macOS use the same `docker compose` commands, with `name=hum2music-$(date +%Y%m%d-%H%M%S).dump`, `mkdir -p backups` and `sha256sum`.

`pg_dump` takes a consistent snapshot while the app is running.

- Back up before every upgrade that adds a migration, and on a regular schedule while the app is in use.
- Copy backups to another disk or machine. They contain voice recordings, so restrict access and encrypt off-site copies.
- Keep several generations. `backups/` and `*.dump` are ignored by Git.

## Verify a backup

Restore into a separate, temporary container. This never touches the live database.

```powershell
$file = "backups/<name>.dump"
if ((Get-FileHash $file -Algorithm SHA256).Hash -ne (Get-Content "$file.sha256")) { throw "checksum mismatch" }
docker run -d --rm --name h2m-restore-check -e POSTGRES_USER=hum2music -e POSTGRES_PASSWORD=check -e POSTGRES_DB=restore_check postgres:16-alpine
Start-Sleep 8
docker cp $file h2m-restore-check:/tmp/backup.dump
docker exec h2m-restore-check pg_restore -U hum2music -d restore_check --no-owner --exit-on-error --single-transaction /tmp/backup.dump
docker exec h2m-restore-check psql -U hum2music -d restore_check -c "SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM tracks) AS tracks, (SELECT count(*) FROM project_takes) AS takes, (SELECT count(*) FROM app_settings) AS settings, (SELECT version_num FROM alembic_version) AS revision;"
docker stop h2m-restore-check
```

Compare the counts with what you expect. Do this periodically and before relying on a backup for an upgrade.

## Recover from a backup

Restore beside the live database so that it stays available for inspection.

1. Stop writers: `docker compose stop frontend backend worker`.
2. Back up the current database, even if it looks damaged.
3. Create an empty database: `docker compose exec -T postgres createdb -U hum2music hum2music_restored`.
4. Copy the dump in and restore it: `docker compose cp backups/<name>.dump postgres:/tmp/restore.dump`, then `docker compose exec -T postgres pg_restore -U hum2music -d hum2music_restored --no-owner --exit-on-error --single-transaction /tmp/restore.dump`.
5. Check the restored rows with `psql`.
6. Point `DATABASE_URL` for `backend` and `worker` in `docker-compose.yml` at `hum2music_restored` and start the stack. Revert that setting to go back.

## Migrations

- Alembic revisions live in `backend/migrations/versions`. The backend applies them at startup in one transaction under an advisory lock, so a failed upgrade rolls back.
- Downgrades raise an error. Recovery from a bad migration means restoring the backup taken before it.
- A test rejects `drop`, `truncate` and `delete from` in revisions.

Before adding a revision:

1. Keep it additive and give new required columns a server default.
2. Add a test that upgrades a database holding representative rows. Run `pytest -m db` in `backend/`; it migrates disposable databases only.
3. Take and verify a backup.
4. Rehearse on the restored copy before stopping the temporary container. Publish a port on `127.0.0.1` when starting it, set `DATABASE_URL` to that copy in the current shell, and run `alembic upgrade head` from `backend/`.
5. Deploy. Keep the backup until the new version has been checked.

## Session format changes

`SESSION_VERSION` in `frontend/src/lib/session-store.ts` and `SUPPORTED_SESSION_VERSIONS` in `backend/app/schemas.py` must change together. Older builds refuse unknown versions and leave the data alone. A new version needs an explicit upgrade path for existing sessions in both the backend and browser storage.
