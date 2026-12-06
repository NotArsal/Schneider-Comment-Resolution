# Runbooks

Proposal Appendix A asks for one runbook per scenario. These cover the MVP as it runs today (one Node server, one PostgreSQL
container, and the optional services of `docker-compose.yml`). Team names are placeholders until the organization assigns them. Steps marked **tested** were carried out on this
installation; the others describe the code's behaviour and still need a drill.

Where to look first: **System status** (administrators) with its open alerts, the server log (lines with `[alert]`), and `GET /api/health`.
Alerts open once, close by themselves, and also go to `ALERT_WEBHOOK_URL` when it is set (**tested**, automated).

## 1. AI outage

| Step | What to do |
|---|---|
| Trigger | Language model calls fail or are slow |
| Detection | System status shows failed calls or "Paused". Drafts carry the note "The language model was not available" |
| Responsible | AI / Platform owner |
| Immediate action | None needed for users. After 3 failures in a row the provider is skipped for 60 seconds at a time. Classification, search and offline drafts keep working (**tested**, automated) |
| Recovery | Check the provider's status and the key in the environment. To switch providers set `AI_PROVIDER`; to run offline, empty the keys. Restart |
| Validation | Request one draft on a test comment. The card names the model that wrote it |
| Escalation | Provider support, if it lasts more than a working day |
| Closure and evidence | Failure counts from System status, the server log, and the AI records of the period (each names its model) |

## 2. Database failure

| Step | What to do |
|---|---|
| Trigger | PostgreSQL stops or is unreachable |
| Detection | `/api/health` answers 503. Pages show an error; nothing is saved |
| Responsible | Operations |
| Immediate action | `docker compose ps`, then `npm run db:up`. A failed write is rolled back as a whole, so no half-saved records exist |
| Recovery | If the data volume is damaged, follow runbook 7 |
| Validation | `/api/health` answers 200, sign in, open a comment |
| Escalation | Database administrator, at once if the volume does not start |
| Closure and evidence | Container log, time of outage, last audit entry before and first after |

## 3. Job queue backlog

| Step | What to do |
|---|---|
| Trigger | Background jobs wait longer than a few minutes, or fail for good |
| Detection | Alerts "background jobs have failed for good" and "the oldest background job is late". With `WORKER=off`, check that `npm run worker` is running. On AWS also the alarms `jobs-late` and `jobs-failed`, and the queue `failed`: one message for each job that failed for good, with its number, kind and error |
| Responsible | Platform |
| Immediate action | Nothing users do is blocked: comments without a vector are found by keywords meanwhile (**tested**, automated). Suggestions and large exports wait |
| Recovery | Read the problem shown beside the failed job. Fix the cause, then press **Try again** (**tested**, automated). A running job says every minute that it is alive; one that has not for 10 minutes, because its server stopped, is picked up again by itself, until the 8th try; after that it is marked failed (**tested**, automated). A web server that is told to stop hands its jobs back at once; `npm run worker` finishes them first. A job whose creator can no longer see its record fails at once, and a reference file it was reading is marked "Failed". SQS or EventBridge down: nothing to do, the rows wait and are sent again (**tested**, automated). Messages in `failed` may be deleted once the job was dealt with: the row is the record |
| Validation | The queue empties |
| Escalation | Development, if the same job fails again after the cause is fixed |
| Closure and evidence | The job's last error and the audit entry RETRY |

## 4. Ingestion failure

| Step | What to do |
|---|---|
| Trigger | An import or a reference document is refused |
| Detection | The message on screen, or "Failed" beside the AI copy on the project page. System status, "Files taken in": under 99% means the platform failed on valid files (**tested**, automated) |
| Responsible | Project manager, then Platform |
| Immediate action | Read the reason. Protected files, macros, scripts, viruses and unknown document numbers are refused on purpose (**tested**, automated). Scanned PDFs are read on the server: up to 5 pages in an import and 100 in a reference document; pages that cannot be read well enough are named |
| Virus scanner down | While `CLAMAV_HOST` is set and the scanner does not answer, every upload is refused with "Files cannot be checked for viruses right now" (**tested** with real ClamAV). Start it again. Emptying `CLAMAV_HOST` switches scanning off: a decision for Enterprise Security |
| File store down | Evidence is kept in the database as "upload pending" and stored by a job when the store is back; it does not count for approval until then (**tested**, automated). Other uploads are refused. Alert: "evidence files are waiting for the file store" |
| Recovery | Correct the file and upload it again. Importing the same file twice is safe: repeats are flagged as duplicates, and a row that became a duplicate after the check is refused unless the person ticked it knowingly (**tested**, automated) |
| Validation | Preview shows the expected rows; the AI copy shows "In use" once the revision is approved and current |
| Escalation | Development, for a file that should be readable |
| Closure and evidence | Audit entries IMPORT, UPLOAD or SYNC with the file's SHA-256 |

## 5. EDMS synchronization failure

| Step | What to do |
|---|---|
| Trigger | A document register cannot be imported, or the scheduled reading of the EDMS fails |
| Detection | Register: the preview lists the rows that cannot be applied and why. Scheduled: alert "... not synchronized with the EDMS", System status row "EDMS", and on the project page the last good reading, the last error and the rows that were left out (**tested**, automated) |
| Responsible | EDMS owner with Project manager |
| Immediate action | Work continues with the last known revisions. The reading tries again by itself after 1, 2, 4 and so on up to 60 minutes |
| Recovery | Register: correct it and compare again. Scheduled: check `EDMS_URL`, `EDMS_TOKEN` and that the account `EDMS_USER` is active and a member of the project, then press **Read it now** on the project page. Neither can move a document back to an older revision (**tested**, automated) |
| Validation | Comparing the same register again shows "No change" for every row; the project page shows a new last reading without a problem (**tested**, automated) |
| Escalation | EDMS owner, if the register itself is wrong |
| Closure and evidence | Audit entry SYNC, with file name or EDMS, SHA-256 and the rows applied |

## 6. Security incident

| Step | What to do |
|---|---|
| Trigger | Suspected misuse of an account, leaked key or leaked data |
| Detection | Failed logins (LOGIN_FAILED) and unexpected downloads or exports in the audit trail |
| Responsible | Enterprise Security |
| Immediate action | Disable the account under Users and access: its sessions end at once (**tested**, automated). With account provisioning, disable it at the identity provider too, or it is switched on again. Revoke a leaked provider key at the provider, then replace it in the environment. A leaked `SCIM_TOKEN`: set the new one, then take the old one out (two may be set, with a comma) |
| Recovery | Change the affected passwords. Rotate the database passwords in the environment and with `alter role` |
| Validation | The old session and the old key no longer work |
| Escalation | Legal and data protection, if personal or customer data may have left |
| Closure and evidence | Export of the audit trail for the period. It cannot be edited, by the app or by the database owner's normal statements (**tested**, automated) |

## 7. Backup restoration

| Step | What to do |
|---|---|
| Trigger | Data loss, or a rehearsal |
| Detection | Reported loss, or runbook 2 |
| Responsible | Operations |
| Backup | `docker compose --profile backup up -d` makes one every 10 minutes into `backups` (`ecp-auto-*.dump`) with a copy of the stored files. Kept: all of two days, then one a day, for 30 days. Once a day one is restored into a throwaway database and every file it names is compared with its SHA-256; a failure is in `docker compose logs backup` (**tested**). **Copy `backups` to another machine**: nothing does so yet. By hand: `docker compose run --rm backup once` |
| Alert | "The last good backup is ... hours old", from 3 hours on, and "No backup was restored as a test for ... hours", from 26 hours on (**tested**, automated). The second means the daily restore fails: read `docker compose logs backup` |
| Immediate action | Stop the app so nothing new is written |
| Recovery | `docker exec schneider-db-1 psql -U postgres -c "create database ecp_restored"`, then `docker exec -i schneider-db-1 pg_restore -U postgres -d ecp_restored < backups/ecp.dump` (**tested** on 3 December 2026). Copy the stored files back to `STORAGE_DIR`, point `DATABASE_URL` and `DATABASE_OWNER_URL` at the new database, run `npm run db:migrate`, start the app. Took 2.5 seconds on the demo data and 7.2 seconds at the size of Table 14: [handover.md](handover.md). What was removed under the retention policy after that backup is back: run the approved removals again |
| Validation | Row counts match, a known comment opens with its history and evidence |
| Escalation | Database administrator |
| Closure and evidence | Restore log, row counts before and after, time taken: add a column to the recovery test record in [handover.md](handover.md) (targets not yet approved, section 16.4) |

## 8. Deployment rollback

| Step | What to do |
|---|---|
| Trigger | A release misbehaves |
| Detection | Failing health check, errors on System status, user reports |
| Responsible | DevOps |
| Immediate action | Start the previous build |
| Recovery | Migrations only add. If one must be undone, restore the backup taken before it (runbook 7) |
| Before every release | Back up, rehearse the migration on a restored copy, then migrate (**tested** for every migration so far) |
| Validation | `npm test`, `/api/health`, one journey by hand |
| Escalation | Development |
| Closure and evidence | Release note, backup name, test output |

## 9. Audit archive does not agree

Not in Appendix A; added because an alert asks for it.

| Step | What to do |
|---|---|
| Trigger | Alert "... audit archives do not agree with the audit trail", or the same under Records |
| Detection | Every file is compared with the database once a week. The message says which: the file was changed, it does not follow the one before, or entry n differs from the database (**tested**, automated) |
| Responsible | Compliance / audit owner with Enterprise Security |
| Immediate action | Treat it as runbook 6. Change nothing. Copy the file and take a backup |
| Recovery | If the file was changed and the database agrees with an older copy of it: put that copy back. If the database was changed: the file is the evidence, and the entries in the last good backup show what they were. Do not edit the trail to make them agree |
| Validation | The file is checked again within the hour and shows no problem |
| Escalation | Legal, if entries were changed on purpose |
| Closure and evidence | Both versions of the file, their SHA-256, the backup, who had database access |

The alert "Audit entries ... are not archived yet" (from 48 hours on) means that the worker for `AUDIT` is not running or cannot write its folder or bucket.

**Move aside.** The worker log says "*name* is there already and is not this archive": a file of that name exists and differs from what
the worker would write, so it is not recorded and nothing is archived after it (**tested**). Treat it as above: copy the file and keep it
as evidence, then move it out of the `audit` folder (in S3: copy it to another prefix; Object Lock keeps the original). The next run
writes the archive again. A file that is the same is recorded without asking: that is a worker that stopped after writing it.

## 10. A platform administrator is locked out, or a new one is needed

Not in Appendix A. Platform administrators approve what administrators do, so no administrator can make one or set their password.

| Step | What to do |
|---|---|
| Who | Whoever runs the server, with the Platform Owner's approval |
| How | On the server: set `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_PASSWORD` (12 characters or more) in `.env.local`, run `npm run platform-admin`, then remove the password from the file |
| Effect | Creates that platform administrator, or sets the password of the existing one, enables it and ends its sessions (**tested**) |
| Record | Audit entry `CREATE` or `RESET_PASSWORD` with the address `server` |
| Last one | The last active platform administrator, and the last active administrator, cannot be disabled (**tested**) |

## Testing S3

```powershell
docker run -d --rm --name s3test -p 127.0.0.1:9090:9090 adobe/s3mock:latest
$env:S3_ENDPOINT='http://127.0.0.1:9090'; $env:S3_BUCKET='ecp-test'; $env:AWS_ACCESS_KEY_ID='x'; $env:AWS_SECRET_ACCESS_KEY='x'
node --test tests/s3.test.ts
docker stop s3test
```
