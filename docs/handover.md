# Operational handover

Index and records for section 18.7. Blank fields are for the organization; nothing here has been signed.

## What is handed over

| 18.7 asks for | Where | State |
|---|---|---|
| Operational runbooks | [runbooks.md](runbooks.md) | All 8 of Appendix A, one for the audit archive and one for platform administrators. Restore and migration were rehearsed, single steps are marked **tested**; full drills are still needed |
| System documentation | [README](../README.md), [architecture.md](architecture.md) (Figures 1 to 8), [data-model.md](data-model.md), [edms-interface.md](edms-interface.md), [decisions.md](decisions.md), [workflow-configuration.md](workflow-configuration.md), [infra](../infra/README.md), the Guide page in the app | As built |
| Support matrix | Below | |
| Monitoring dashboard | Below | Status page built; CloudWatch written, never run |
| Backup and restore evidence | Below | Measured on one PC |
| Known issues | Below | |
| Ownership transfer | Below | Names blank |
| Acceptance (18.3 to 18.5) | [acceptance-tests.md](acceptance-tests.md) | Scripts; not run as acceptance tests |
| Management of change (18.8) | [change-management.md](change-management.md) | Form and register; no approvals yet |
| State against the proposal | [requirements-status.md](requirements-status.md), [performance.md](performance.md), [ai-evaluation.md](ai-evaluation.md) | |

## Support matrix

| Part | Version | Remark |
|---|---|---|
| Node.js | 24.2 or newer; 26 in the image | Tested on 26 only |
| PostgreSQL | 17, with pgvector 0.8 | Image `pgvector/pgvector:pg17` |
| Next.js / React | 16.5 / 19 | |
| Docker | Compose v2 | Database, backup, scanner, worker |
| ClamAV (optional) | 1.5 | About 2 GB of memory. Set to 260 MB files in `docker-compose.yml`; its own limit is 100 MB. Without it files are not scanned |
| Browser | Current Chrome or Edge | Checked in the built-in Chromium, also at phone width. Firefox and Safari not checked |
| Operating system | Windows 11 here; Linux in the image | |
| Language model (optional) | Amazon Bedrock, Groq or Anthropic | Not approved: invented data only. Bedrock only tried against a pretend service |
| Files | PDF, Excel `.xlsx`; more types as evidence | Evidence 250 MB (`MAX_UPLOAD_MB`), reference PDFs 25 MB, imports 10 MB and 2,000 rows, PDF 300 pages, scans 5 pages in an import and 100 in a reference. EDMS: 20,000 documents for a project |
| Text recognition, search by meaning | English | Printed text only |

| Support | Who | Hours | Reached by |
|---|---|---|---|
| First line (users) | | | |
| Second line (platform) | | | |
| Third line (development) | | | |
| Security incidents | | | |

## Monitoring dashboard

**System status** (administrators, platform administrators), and `GET /api/health` for a load balancer.

| Figure | Target | Where |
|---|---|---|
| Availability, last 30 days | 99.9% | System status. Seen from inside: a server that is off counts as unavailable, a broken network does not |
| Files taken in, last 30 days | 99% of valid files | System status. Files refused as not valid are counted apart |
| API p95 | 2 s | System status |
| Jobs waiting or failed, files waiting, last backup, audit archive, EDMS, processor, connections, language model | Alerts | System status, log lines with `[alert]`, `ALERT_WEBHOOK_URL` |
| Escalations open, overdue, time to close | — | Project report |
| Drafts accepted, changed, rejected and why, with grounding | No "higher is better" (16.2) | System status |
| Language model calls, failures, average and p95 time, last error, last 30 days | — | System status. Of every server, across restarts (`llm_calls`, kept 30 days) |

Both 30-day figures began on 3 December 2026 and say little until they have run for a month.

## Backup and restore evidence

Every 10 minutes (`docker compose --profile backup up -d`, running on this PC since 3 December 2026). Once a day a backup is restored into
a throwaway database, counted, and every stored file is compared with the SHA-256 in the database. An alert opens when the last good one
is 3 hours old, and when no backup was restored as a test for 26 hours. Kept: all of two days, then one a day, for 30 days.

### Recovery test record (16.4)

| | RPO | RTO |
|---|---|---|
| Target (proposed, Table 11) | 15 minutes or less | 1 hour or less |
| Business owner | | |
| Approval date | | |
| Test method | Age of the newest backup | Restore into a new database, copy the files, migrate, start the server on it, first answer |
| Evidence | `ecp-auto-20261203-111746.dump`, `ecp-auto-20261203-114935.dump`; counts below | Same |
| **Achieved** | **Up to 11 minutes while the PC is on (every 10 minutes, and the backup itself takes 25 seconds at full size). Met here; not while the PC is off, and not if its disk is lost** | **2.5 seconds on the demo data; 7.2 seconds at the size of Table 14, on one PC. Met here** |
| What AWS needs | Point-in-time backups; written in Terraform, never run | The same drill at full size on AWS |

| Drill, 3 December 2026 | 1 | 2 |
|---|---|---|
| Backup | 11:17 UTC | 11:49 UTC |
| Database restored / files copied / migrated (after start) | 0.9 s / 0.9 s / 1.1 s | Same |
| Health check / sign-in page answered | 2.4 s / 2.5 s | Same |
| Comments / audit events | 78 / 353 | 78 / 358 |
| Last audit event in it | 10:51:13 UTC | 11:47:41 UTC |
| Files identical to the originals | 13 of 13 | 13 of 13 |

Finding of drill 1: the demo data had stored a placeholder instead of a SHA-256 for its 13 files, so they could not be checked. The
files themselves were complete. New demo data stores the real value, and each backup now checks it. Existing demo rows keep the
placeholder, because evidence records cannot be changed; for those only presence is checked.

| Drill at the size of Table 14, 3 December 2026 | |
|---|---|
| Size | 1,003 projects, 100,010 documents, over 100,000 comments with vectors, 845,896 rows in 46 tables, 357 MB |
| Backup written | 25.0 s, 192 MB |
| Database restored / migrated / health check / sign-in page (after start) | 6.0 s / 6.2 s / 7.2 s / 7.2 s |
| Row counts | The same in all 46 tables |
| Left out | Stored files: evidence is copied at the speed of the disk or network, on top of this |

The times do not include noticing the failure, deciding, and reaching the machine.

## Release, migration and rollback plan (18.6)

| # | Step | Evidence |
|---|---|---|
| 1 | Change approved, [change-management.md](change-management.md) | Form |
| 2 | `npm run typecheck`, `npm test`, `npm run build`, `npm audit` | Output |
| 3 | Back up: `docker compose run --rm backup once`; on AWS a snapshot | Name |
| 4 | Rehearse: restore it into a new database, migrate that, compare row counts, start the new version on it | Counts |
| 5 | Announce; stop the workers, then the server | |
| 6 | `npm run db:migrate`. Never `db:reset`: it deletes everything | Output |
| 7 | Start the new version; `/api/health` is 200 | |
| 8 | By hand: sign in, open a known comment, create one in a test project | |
| 9 | Watch System status for an hour | |

**Go back when** the health check fails, a journey of step 8 fails, or an alert opens that was not there before.
**How:** start the previous version. Migrations only add, so it runs on the new tables. Only if data was damaged: stop, restore the
backup of step 3 (runbook 7), and say which work since then is lost.

Migrations 002 to 019 have gone this way on this PC. On AWS the plan is in `deploy.yml` and has never run.

| Migration 009 (3 December 2026) | |
|---|---|
| Backup | `backups/ecp-before-009.dump` |
| Rehearsed on a copy | Yes |
| Row counts before and after | Same; three new tables, one new column |
| Seen on first start | 4 demo comments were escalated, as intended: CMT-00002, 00060, 00066, 00076 |

| Migrations 010 and 011 (3 December 2026) | |
|---|---|
| What | Upper and lower case are the same in a document number and a revision (010), a project code and a customer name (011) |
| Backups | `backups/ecp-before-010.dump`, `backups/ecp-before-011.dump` |
| Rehearsed on a copy | Yes, also with planted pairs: each refuses and changes nothing |
| Row counts before and after | Same |
| If it refuses | The message names the rows. Rename one of them, then run it again |

| Migrations 012 to 017 (3 December 2026) | |
|---|---|
| What | 012 rejection of one evidence item; 013 account provisioning; 014 retention, holds, audit archive; 015 AI requests and exports in the background; 016 EDMS interface; 017 indexes for the size of Table 14 |
| Backups | `backups/ecp-before-012.dump`, `-014`, `-015`, `-016`, `-017` (013 went with 012) |
| Rehearsed on a copy | Yes, each, and a second run changes nothing |
| Row counts before and after | Same |

| Migration 018 (4 December 2026) | |
|---|---|
| What | The gaps in the implicit state machines, closed: which records a removal takes, accounts that are disabled leave their projects, the restore test as a figure of its own, language model figures in the database (`llm_calls`), declined reopen requests |
| Backup | `backups/ecp-before-018.dump` |
| Rehearsed on a copy | Yes, and a second run changes nothing |
| Row counts before and after | Same; one new table (`llm_calls`). No disabled account had a project, so none was removed |
| After it | One backup by hand, restored as a test: `ecp-auto-20261204-060709.dump`, 78 comments, 361 audit events, 13 files complete |

| Migration 019 (4 December 2026) | |
|---|---|
| What | Time limits for the app's database connections: 2 minutes for one statement, 5 minutes for a transaction left open. The owner, migrations and backups have none |
| Backup | `ecp-auto-20261204-064826.dump`, restored as a test: 78 comments, 363 audit events, 13 files complete |
| Rehearsed on a copy | Not needed: it changes no table. A role's settings hold for the whole database server, so the test run had already set them |
| Row counts before and after | Same |
| If a limit is met | The connection is closed and thrown away, and the request fails with an error. Look for the query in the server log: no page or job of the app comes near either limit |

## Known issues

| # | Issue | Effect | What to do meanwhile |
|---|---|---|---|
| 1 | Nothing has run on real AWS, GitHub Actions or CloudWatch | Deployment is unproven | Treat the first deployment as a test |
| 2 | Backups stay on the same PC, and stop while it is off or asleep | Everything with the disk can be lost | Copy `backups` elsewhere |
| 3 | No language-model provider is approved | Real comments must not be sent | Leave the keys empty for real data |
| 4 | Classification 82.5% on a synthetic set; target 90% on an approved one | Not accepted | People decide every classification |
| 5 | The EDMS reading follows our own interface, tried against a pretend EDMS only | The real product will need an adapter or a change | [edms-interface.md](edms-interface.md), part C |
| 6 | SQS, EventBridge, Bedrock and Object Lock only tried against pretend services | 17.2 cannot be completed | The first AWS environment |
| 7 | No retention period is set | Everything is kept | Records / Legal sets the periods on the page Records |
| 8 | One request may take five minutes | 250 MB needs a line of about 7 Mbit/s | Split larger files on slower lines |
| 9 | Single sign-on and account provisioning only tried with pretend providers | Unproven with the real one | Accounts by hand until then |
| 10 | Offline, conflicts between sources are found only where they give different values | A conflict in words is not seen | Read the sources |
| 11 | Availability here is measured from inside; the outside probe is written for AWS only | Not the contractual figure | Run the probe |
| 12 | Text recognition is English and printed only | Handwriting and drawings are not read | Type those comments |
| 13 | Text removed under retention stays in the audit trail, in status reasons, and for up to 30 days in backups | Not a complete erasure | Say so to whoever asks for one (ADR-018) |
| 14 | Demo files of older installations have no real SHA-256 | Only their presence is checked | None needed; demo data only |
| 15 | Accounts of demo data share one password | Only for local use | Set up real ones without demo data (`FIRST_ADMIN_EMAIL`). Platform administrators are made on the server: `npm run platform-admin` (runbook 10) |
| 16 | No penetration test by someone outside | 18.5 incomplete | |

Corrected by hand on 3 December 2026, after backup `ecp-auto-20261203-131257.dump`: the false warning "Values not found: 00" was taken out of
five demo drafts (AI records 4, 8, 12, 13, 15). It came from the project code NG-SUB-00; the code no longer makes it.

Corrected by hand on 4 December 2026, after backup `ecp-auto-20261203-184106.dump`: 47 closed demo comments (ids 5 to 51) said that evidence
is required and had none. They now say it is optional, as new demo data does. Nothing else changed; the audit trail has no entry for it.

## Ownership transfer (Table 15)

| Area | Owner | Person | Accepted on |
|---|---|---|---|
| Platform | Platform Owner | | |
| Workflow configuration | Business Process Owner | | |
| Engineering decisions | Authorized Engineering Authority | | |
| EDMS master data | EDMS Owner | | |
| User identity | Enterprise IAM | | |
| Security | Enterprise Security | | |
| AI models | AI / Platform Owner | | |
| Prompt templates | AI Governance Owner | | |
| AI approval policy | Engineering and AI Governance | | |
| Data retention | Records / Legal Owner | | |
| Audit records | Compliance / Audit Owner | | |

To hand over with it, outside this folder: the keys and passwords (never in a document), access to the machine or AWS account, the
source, and one walk through the runbooks with the people who will use them.
