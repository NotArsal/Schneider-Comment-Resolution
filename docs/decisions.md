# Decision records

ADR-001 to ADR-003 are the proposal's own (Table 18). The others were taken while building. **None has been approved by the
organization yet**; the approver column of [change-management.md](change-management.md) is where that is recorded.

Status: *as proposed*, *differs* from the proposal, or *own* (the proposal leaves it open).

## The proposal's decisions

| ADR | Decision | As built | Look at it again when |
|---|---|---|---|
| ADR-001 | ECS Fargate instead of Kubernetes | As proposed, in Terraform only; never applied to a real account. Here it runs on one PC | Orchestration scale or company standards ask for Kubernetes |
| ADR-002 | PostgreSQL with pgvector | As proposed: PostgreSQL 17. Vectors are compared without an index, which is exact and fast enough at 100,000 comments, also for one person in all 1,000 projects ([performance.md](performance.md)) | Far more than 100,000 comments for one person; `db/schema.sql` says how to add an index |
| ADR-003 | Modular backend with independent workers | As proposed: modules in `lib/`, and the five workers of 15.3, each with its own queue, role and scaling. Differs only in ADR-004 | One part must be owned on its own |

## Taken while building

### ADR-004 One Next.js application (differs: the proposal names a separate NestJS backend)

**Decision.** Screens and API are one deployment. Business rules are in `lib/` and do not import the framework.
**Why.** Three people; one thing to build, deploy and secure. The rules can move: the tests call them without a web server.
**Price.** Screens and API scale together.
**Again when** another system needs the API under its own release plan.

### ADR-005 Jobs are rows first, then travel by EventBridge and SQS (as proposed in 13.1, with the outbox in PostgreSQL)

**Decision.** A job is a row, written in the same transaction as the change that causes it. With `EVENT_BUS` and `JOB_QUEUE_URL` it is
published to EventBridge, which puts it in the queue of the worker for its kind. The message holds only the number of the row.
**Why.** No change without its job and no job without its change. A message that comes twice, late or never does no harm: the row
decides. Without AWS the workers read the table, so the same program runs on one PC.
**Price.** Trying again is by the table, so SQS's own redelivery is only for a worker that died.
**Again when** other systems must receive events: the bus is there, the event types are not yet a contract.

### ADR-006 Language model behind a gateway, with an offline version (as proposed, Bedrock included)

**Decision.** `lib/llm.ts` is the only place that calls a model: Amazon Bedrock (`BEDROCK_MODEL`), Groq or Anthropic. Without one, or
when it fails, drafts are assembled from sources on the server.
**Why.** 13.3: the work must go on without AI. Bedrock keeps the text inside the AWS account, but needs one and an approved region.
**Price.** Offline drafts are simpler. Conflicts of values between sources are found offline too, conflicts in words are not.
**Again when** the provider is approved (Appendix D). Until then only invented data may be used.

### ADR-007 Vectors are made on this server (own)

**Decision.** `all-MiniLM-L6-v2`, run in the application.
**Why.** Comment text stays here; it ranked the right case first in 97.6% of the test questions, against 96.4% for the alternative.
**Price.** English only. Changing the model means making all vectors again, which the jobs do.
**Again when** real comments in other languages arrive, or the approved test set says otherwise.

### ADR-008 Confidence is measured, not stated by a model (10.2, as proposed)

**Decision.** Two classifiers vote. The confidence is how often that outcome was right in testing. Disagreement suggests nothing.
**Price.** Two levels, not a fine scale.
**Again when** the approved test set exists.

### ADR-009 Row-level security as a second, independent layer (own in its form; 12.3 asks for the result)

**Decision.** Every query runs as a named person; the database repeats the access rules.
**Why.** A forgotten check in the code then shows nothing.
**Price.** About half the work of a new table is its policies. A test fails when a table has none.

### ADR-010 Text copies of approved documents only (own)

**Decision.** The platform keeps the text of a document revision only if someone added it for the assistant, and uses it only while
that revision is approved and current. The EDMS stays the owner (8.1).
**Again when** the EDMS interface is settled: the text could then be read on demand.

### ADR-011 Files on disk or in S3, random names, never overwritten (14.2, as proposed)

**Decision.** The same code for both, chosen by `S3_BUCKET`. Each file's SHA-256 is in the database, and backups are checked against it.

### ADR-012 Package is a rule of retrieval, not of access (own reading of 11.2)

**Decision.** Another project's case is left out when both packages are stated and differ. The same project, or a package nobody
stated, is never ruled out.
**Why.** 11.2 says "relevant project or package". Leaving out cases without a package would leave out nearly all of them.
**Again when** packages are always filled in: then an unstated one could be ruled out.

### ADR-013 Severity and priority by a project's own rules (own reading of Table 7)

**Decision.** Words and phrases for critical and major, days to the due date for each priority, set by the project manager with a reason.
A project without its own follows the general rules.
**Why.** Table 7 asks for project criteria; a fixed list can be explained to the engineer who decides.
**Price.** It finds words, not meaning. The suggestion names the rule it used.

### ADR-014 Escalation by the system only where someone already owns the work (own)

**Decision.** Three days after its due date, work with an owner is passed to the project's managers once for that date. Work without an
owner is on the project manager's list anyway. Nothing is recorded while there is nobody to tell.
**Again when** the business sets its own days (`ESCALATE_DAYS`) or a second level above the project manager.

### ADR-015 Availability measured from inside (own)

**Decision.** Each minute a web server runs and reaches the database is counted.
**Why.** Works without any other service.
**Price.** It cannot see the network or the load balancer, and a PC that is switched off counts as unavailable. The contractual figure
of 99.9% needs a probe from outside; CloudWatch is the place for it.

### ADR-016 Invalid files do not count against ingestion (own reading of Table 12)

**Decision.** Success is files read ÷ (files read + files the platform failed on). Files refused as not valid are counted apart.
**Why.** Table 12 says "valid document ingestion".

### ADR-017 Kept by the team

1. A customer's "not accepted" does not block closing. 2. The evidence rule of a comment can change after approval. 3. Comments can be
added to superseded revisions.

### ADR-018 Nothing is removed by a clock alone (own reading of 21.2, 21.3)

**Decision.** A period is set for each kind of data, with a reason. The platform only proposes; someone other than the person who set the
period approves; a legal hold on a project, a customer or everything stops it. Removal replaces the text by a marker and takes the files
out; the row stays, so counts and the trail still fit. Audit trail, open comments, published sheets: never.
**Why.** 21.2 leaves the durations to the organization and 21.3 asks for respect of holds, audit and dependencies.
**Price.** Status reasons and the audit trail keep what people wrote there, backups keep older text for up to 30 days, and S3 keeps old
versions of files for `backup_days`.
**Again when** the records policy names durations, or asks that the audit trail itself ends some day.

### ADR-019 Audit archive in chained files (14.5)

**Decision.** Once a day the new audit entries are written to a file that names the SHA-256 of the file before it. Every file is compared
with the database once a week; a difference opens an alert. On AWS the files are in a bucket with Object Lock.
**Why.** The database's own triggers stop the application and its owner's normal statements, not someone who removes the triggers.
**Price.** On one PC the files are a folder: a change is noticed, not prevented.

### ADR-020 AI requests and large exports run in the background (15.3)

**Decision.** Pressing a button writes a request; a worker answers it and the page shows it when it is there. Exports over 1,000 rows
are a file, kept a week, that opens only for the person who asked and only while they still belong to all its projects.
**Why.** A slow model or a large file must not hold a web server. Pressing twice asks once.
**Price.** A suggestion appears a moment later, not in the answer to the click.

### ADR-021 Accounts come from the identity provider, projects do not (12.1)

**Decision.** SCIM makes, changes and ends accounts with one of five roles. It makes no administrators, and of an administrator it can
only end the account, never the last one. Which projects a person sees is given inside the platform.
**Why.** A group in a directory says who someone is, not which customer's records they may read (12.3).

### ADR-022 The EDMS is read whole, on a schedule (8.3)

**Decision.** Every 15 minutes the platform asks for the list of each project and compares it with what it has, by the identifiers of
the EDMS. It is the same comparison and the same refusals as for a register. Rows that do not fit are left out and listed.
**Why.** Asking for the whole list each time needs nothing from the EDMS but a list, and cannot miss an event.
**Price.** Up to 15 minutes late; 20,000 documents for one project.
**Again when** the product is known and offers signed events.

### ADR-023 Files up to 250 MB travel in pieces (Table 14)

**Decision.** An upload goes to a temporary file while it is measured, hashed and screened, then to the scanner, then to the store. Only
files up to 25 MB can wait in the database while the store is down.
**Price.** The server gives one request five minutes, so 250 MB needs a line of about 7 Mbit/s.

### ADR-024 The vector model runs on one thread (own)

**Decision.** One processor thread for each vector.
**Why.** Comments are short. With a thread for each processor the same answer took ten times the processor time, and at 50 people that
was most of the waiting (p95 227 against 106 ms).
