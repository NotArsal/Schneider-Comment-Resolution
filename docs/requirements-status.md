# Requirement status

Against proposal V-1.1 (01 October 2026), checked 4 December 2026. "Test" means an automated test in `tests/`; "Browser" means it was
done on screen. Nothing here replaces the formal FAT, UAT and security validation of chapter 18.

Legend: ✅ built and verified. 🟡 partly built. ❌ not built. 🏢 waits for the organization.

## V1 mandatory scope (Table 1)

| Area | Status | Built | Missing |
|---|---|---|---|
| Identity | 🟡 | Single sign-on with OpenID Connect and PKCE, optional MFA requirement, account linking that an email address alone cannot bypass (Test: mock provider, forged, foreign, expired and replayed tokens). Accounts made, changed and ended by the identity provider with SCIM 2.0; it can make no administrators and never ends the last one (Test). Local sign-in: hashed passwords, lockout, 8-hour sessions, password change, reset and unlinking by an administrator, instant removal of access | Connecting both to the real provider (🏢) |
| Access | ✅ | 7 roles × customer × project × action; row-level security as a second, independent layer (Test: holds with the app's own checks removed). Limits on single documents. Administrator permissions set by the platform administrator, who is made on the server only, never by an administrator (Test). A disabled account leaves its projects (Test) | |
| Projects | ✅ | Create, edit, members, close when finished, reopen, report. Escalation to the project manager: by itself 3 days after a due date, or by hand with a reason; the manager records how it was handled (Test, Browser) | A second level above the project manager is not described in the proposal |
| Documents | ✅ | Document and revision references, approval status, security class, limited access, carry-forward. Synchronization by register, and on a schedule from an EDMS that offers the interface in [edms-interface.md](edms-interface.md) (Test: pretend EDMS) | The real EDMS (🏢) |
| Comments | ✅ | Create, import (Excel, PDF, scanned PDF), search by words and meaning, assign singly or in bulk, track, overdue, reminders, duplicates (Test) | Handwriting and drawings: only printed English text is recognized |
| Workflow | ✅ | 11 states, 5 exceptional, all transitions enforced on the server and again by the database. Ended comments accept only a reopen, a reopen request or customer feedback. Closure conditions per customer and project (Test), see [workflow-configuration.md](workflow-configuration.md). The gaps found in the implicit state machines on 4 December 2026 are closed, each with a test (`tests/faults.test.ts`) | The list of configurable conditions needs approval (🏢) |
| Resolution | ✅ | Response versions with disposition, clarification, decision, action, proposed resolution | |
| Evidence | ✅ | Upload up to 250 MB, screening, virus scan when ClamAV is set up, versions, approval with the response, rejection of one item with a reason. A file waits when the file store is down (Test; 240 MB and real ClamAV by hand) | |
| CRS | ✅ | Generate, review, approve, publish and lock, withdraw, versions (a new version withdraws older unpublished ones), Excel, print | |
| AI | 🟡 | All 7 functions of Table 7, see below. Requests are made by background workers. Groq, Claude or Amazon Bedrock (Test: pretend Bedrock), or none | Approved test set; provider approval (🏢) |
| Search | ✅ | Filters, words, meaning | |
| Audit | ✅ | Append-only, every change, sign-ins, failed sign-ins, downloads, exports. Archive in files that are chained by SHA-256 and checked weekly against the database; in an S3 bucket with Object Lock on AWS (Test; Object Lock against a pretend S3). Retention and legal hold below | Durations (🏢) |
| Reporting | ✅ | Home per role, project report, comment and audit CSV, CRS. Large exports are made in the background, kept a week, and open only for the person who asked (Test) | |
| Storage | ✅ | PostgreSQL. Files in S3 when `S3_BUCKET` is set, otherwise on disk; random names, SHA-256, never overwritten (Test: against an S3-compatible server) | A run against real AWS (🏢) |
| Async processing | ✅ | Transactional outbox, retries with growing delays, dead-letter state, retry by an administrator, separate workers by kind of job. EventBridge and SQS with a dead-letter queue carry the jobs when they are set up (Test: against a pretend AWS); without them the workers read the table | A run against real AWS (🏢) |

## AI (chapters 10 and 11)

| Requirement | Status | How |
|---|---|---|
| Classification, severity, priority, similarity, summary, drafting, traceability (Table 7) | 🟡 | Each needs a person's decision before anything changes (Test). Severity and priority follow the project's own words and days, or the general ones; the suggestion names which (Test, Browser). They find words, not meaning |
| Confidence not self-reported (10.2) | ✅ | Measured accuracy of two voters agreeing or not; thresholds of Table 8 are settings |
| Recommendation, confidence, sources, reason, Accept / Modify / Reject, decision record (10.3) | ✅ | Browser, Test |
| Source priority (11.3) | ✅ | Approved project documents before earlier cases |
| Conflicts surfaced (11.3) | ✅ | Reported by the language model and, independently of it, found by comparing values of the same quantity: an earlier case that says 25 kA and a project document that says 31.5 kA are named in the draft, offline too (Test). A conflict in words alone is found only by the language model |
| Retrieval rules (11.2) | ✅ | Customer, project, approval, discipline, current revision, closed, not retired, package: all before any model (Test). How package is read is ours: ADR-012 |
| Knowledge lifecycle (11.4) | ✅ | Draft, Reviewed, Approved, Retired. Reopening retires the case (Test) |
| Pipeline (11.1) | ✅ | Validate, parse, chunk, screen, embed, store, filter, retrieve, cite, human review. Scanned pages are read on the server itself, with a confidence (Test) |
| Injection detection, content screening, input and output validation (10.4) | ✅ | Suspicious text is never sent or indexed; citations, values and JSON shape are checked; unsupported values are pointed out (Test) |
| Sensitive-information filtering (10.4) | 🟡 | Emails, phone numbers, people's names. Not a full data-loss filter |
| Provenance, request logging, prompt and model versions (10.4) | ✅ | Kept with every suggestion |
| Restricted documents (10.4) | ✅ | Their text is never sent to a language model, and they are a source only for their own comments (Test) |
| Works without AI (13.3) | ✅ | Test: wrong answers, refusals, errors, timeouts, outage |

## Other chapters

| Section | Status | Note |
|---|---|---|
| 6, 9 Workflow, approval gates, 8 closure checks | ✅ | Test: each check blocks on its own |
| 7 Data model, traceability | ✅ | Figure 3 with its primary and foreign keys: [data-model.md](data-model.md). Composite keys: a comment cannot point at another document's revision (Test) |
| 8.3 EDMS synchronization | 🟡 | Controlled batch, and scheduled every 15 minutes through a documented interface: identifiers of the EDMS, what does not fit is listed with its reason, growing delays and an alert when it fails (Test). Real-time events need the EDMS product (🏢) |
| 8.4 Revision handling | ✅ | Test |
| 12.3 Isolation | ✅ | Test, including another customer's cases for someone who belongs to both |
| 12.1 Identity | 🟡 | OIDC built and tested against a mock; session policy is 8 hours until IAM decides |
| 13.2 Dependency failures | ✅ | AI, jobs, database, S3, SQS and EventBridge: work waits, is tried again, and nothing is lost (Test); uploads wait while the file store is down (Test) |
| 15 AWS deployment, WAF, Terraform | 🟡 | Terraform in [infra](../infra/README.md): CloudFront, WAF, private load balancer, API and five workers, EventBridge, SQS, RDS, S3, Object Lock, Bedrock endpoint, one role for each service. Validated and applied to a pretend AWS, **never to a real account** (🏢) |
| 16.1 Technical monitoring | 🟡 | Status page: API p95 and errors, processor, connections, memory, jobs, uploads, backups, audit archive, EDMS, language model (calls, failures, average and p95 time, last error over 30 days, of every server). Alerts on the page, in the log and to a webhook (Test). CloudWatch alarms, queue age and an outside probe are written, not run |
| 16.2 Business monitoring | ✅ | Home and project report. Grounding results of drafts beside the acceptance rate (Test) |
| 16.4 Disaster recovery | 🟡 | A backup every 10 minutes here, so with the time it takes no more than 15 minutes of work are lost while the PC is on; proven by a restore once a day, with an alert when none succeeded for 26 hours. Recovery measured: 2.5 seconds on the demo data, 7.2 seconds at the size of Table 14, [handover.md](handover.md). Point-in-time backups on AWS are written, not run. Targets not approved (🏢) |
| 17.1 Functional tests | ✅ | |
| 17.2 Integration tests | 🟡 | PostgreSQL, S3-compatible storage, SQS, EventBridge, Bedrock, EDMS and identity provider, all except PostgreSQL as pretend services. The real ones 🏢 |
| 17.3 Security tests | ✅ | All nine topics. No external penetration test |
| 18.5 Library updates | ✅ | `npm audit`: none known on 3 December 2026; checked on every change by CI |
| 17.4 AI validation | 🟡 | Runs on a synthetic set. Needs an approved one (🏢) |
| 17.6 Targets | 🟡 | All are measured, most only here: p95 of 0.11 seconds against 2; RPO and RTO met here; ingestion success and availability since 3 December 2026 (too short to judge; on AWS a probe from outside is written). Classification is 82.5% against 90% on the synthetic set |
| 18.3 to 18.5 FAT, UAT, security scripts | 🟡 | Written: [acceptance-tests.md](acceptance-tests.md). Not run as acceptance tests; no outside penetration test (🏢) |
| 18.6 Release, migration, rollback plan | 🟡 | [handover.md](handover.md). Followed here for every migration; not on AWS |
| 18.7 Handover | 🟡 | Everything asked for is written: [handover.md](handover.md). Names, support hours, approvals and sign-offs are blank (🏢) |
| 8.2 EDMS interface contract | 🟡 | Draft, with the part the platform reads already built: [edms-interface.md](edms-interface.md). Needs the EDMS owner (🏢) |
| 23 Decision records | 🟡 | [decisions.md](decisions.md). Not approved (🏢) |
| 17.5 UAT journeys | 🟡 | All 12 work (Test) and have scripts; business users have not run them |
| 18.8 Management of change | 🟡 | Sequence, form and register: [change-management.md](change-management.md). Versions are recorded. Nothing in the register is approved yet (🏢) |
| 19.2 Duplicate detection | ✅ | Test |
| 19.3 Capacity | ✅ | Measured at the whole of Table 14: 50 people, 1,000 projects, 100,000 documents, 100,000 comments, 10,000 AI requests a day (36 a second are possible offline), 250 MB files: [performance.md](performance.md). On one PC, not on AWS |
| 14.5, 21.2, 21.3 Retention, legal hold, archival | ✅ | A period for each kind of data, set with a reason; nothing has one at the start. The platform proposes, a second person approves, then it is removed; a hold stops everything it covers. Published sheets, open comments and the audit trail are never removed (Test). The durations are the organization's (🏢) |
| Figures 1 to 8 | ✅ | [architecture.md](architecture.md), drawn from what exists |
| 22 Production readiness | 🟡 | See below |
| Appendix A Runbooks | ✅ | All 8, and two more (audit archive, platform administrators): [runbooks.md](runbooks.md). Drills still needed |

## Production readiness (Table 17)

| Requirement | Status | Evidence |
|---|---|---|
| Tenant and project isolation | ✅ | Tests |
| RLS enabled | ✅ | Test checks that no table with project data was forgotten |
| Audit immutability | ✅ | Test, as the app and as the database owner. Archive outside the database, chained and checked; Object Lock on AWS (Test against a pretend S3) |
| Backup restore | 🟡 | `scripts/backup.sh`, every 10 minutes when its service is started. Once a day one is restored into a throwaway database and its files are compared with their SHA-256. An alert when the last good one is three hours old. It stays on this machine until someone copies it |
| AI outage handling | ✅ | Tests |
| State transition enforcement | ✅ | Tests |
| Unauthorized closure blocked | ✅ | Tests |
| RAG access filtering | ✅ | Tests |
| Secrets protected | 🟡 | Only in the environment, never in the image or the browser. Secret scan in CI (a planted key is found). Secrets Manager in Terraform, not run |
| Terraform | 🟡 | `terraform validate` and `terraform test` pass. Never applied to a real account |
| Monitoring active | 🟡 | Status page and alerts. CloudWatch not run |
| DR documented | 🟡 | Runbook 7 and a recovery test record with measured values, also at full size. Owner and approval blank (🏢) |
| AI validation completed | ❌ | Needs the approved golden set |

## What only the organization can settle (Appendix D, plus what we found)

1. Identity provider and session policy. 2. EDMS product and interface. 3. AWS region, account and data residency. 4. Retention, legal
hold durations (the mechanism is built). 5. Recovery targets. 6. File size limits other than the 250 MB of Table 14. 7. Which closure conditions are configurable. 8. Rules for exceptional states.
9. **Approval of a language-model provider** before any real comment is sent. 10. **A real, labelled test set**, and a review of the
category definitions: two annotators agreed on only 82% of the test comments. 11. Whether cases on superseded revisions should really
be excluded from reuse (11.2 says so; most old cases end up there).
