# Engineering Comment Platform (MVP)

A controlled workflow for engineering review comments: from a comment on one exact document revision, through review, response,
evidence and approval, to a published resolution sheet and closure. An assistant suggests; people decide; everything is recorded.

Built against proposal V-1.1. What is done and what is not: [docs/requirements-status.md](docs/requirements-status.md).

## Run it

Needs Node 24.2 or newer (tested on 26) and Docker Desktop running.

```powershell
npm install
Copy-Item .env.example .env.local
# now write your own DEMO_PASSWORD into .env.local
npm run db:up
npm run db:setup
npm run db:demo
npm run dev
```

`db:setup` downloads the search model once (about 23 MB). `db:demo` adds a lively example project; everything in it is invented.

Open http://localhost:3000 and click a demo user. These buttons appear only under `npm run dev`, which accepts connections from this
computer only. Already have an older copy? Run `npm install` and `npm run db:migrate`: it upgrades the database and keeps all data.

| Login | Role |
|---|---|
| engineer@demo.test, engineer2@demo.test | Engineer |
| reviewer@demo.test | Reviewer, may close |
| pm@demo.test | Project manager |
| customer@demo.test | Customer |
| auditor@demo.test | Auditor |
| admin@demo.test | Administrator |
| platform@demo.test | Platform administrator |
| outsider@demo.test | Engineer on another customer's project |

To type a login instead of clicking: the password is the text after `DEMO_PASSWORD=` in `.env.local`. Five wrong attempts lock that
email for 15 minutes; restarting the server clears it.

## Commands

| Command | What it does |
|---|---|
| `npm test` | All tests, on a separate throwaway database |
| `npm run db:migrate` | Upgrades the database, keeps data. Back up first: [docs/runbooks.md](docs/runbooks.md) |
| `npm run db:reset` | **Deletes all data** and starts again |
| `npm run platform-admin` | Creates a platform administrator, or sets its password, from `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_PASSWORD`. Administrators cannot |
| `npm run ai:evaluate` | Measures classification and search |
| `npm run ai:evaluate-drafts` | Measures drafting (uses the language model) |
| `npm run ai:label`, `npm run ai:train` | Collects votes, then retrains the classifier |
| `npm run worker` | Background jobs in their own process. Set `WORKER=off` for the web server then |
| `npm run load-test` | Fills the throwaway database and measures: [docs/performance.md](docs/performance.md) |
| `docker compose run --rm backup once` | One backup, restored once as a check. `docker compose --profile backup up -d` makes one every 10 minutes |
| `docker compose --profile scan up -d` | ClamAV. Then set `CLAMAV_HOST=127.0.0.1` |
| `docker build -t ecp .` | One container with the whole app |

## The assistant

Works without any outside service: classification and search run on this computer, and drafts are assembled from sources. Put a
`GROQ_API_KEY` or `ANTHROPIC_API_KEY` in `.env.local`, or a `BEDROCK_MODEL`, to have a language model write drafts and summaries and vote on categories.
Comment text and approved sources are then sent to that provider, with emails and phone numbers removed and no names of people.
**Use invented data only until the organization has approved the provider.** If the provider fails, the offline version is used.

How good it is, and how that was measured: [docs/ai-evaluation.md](docs/ai-evaluation.md).

## Off until you set them

Each is one or a few lines in `.env.local`, explained in [.env.example](.env.example): single sign-on (`OIDC_*`), accounts from the identity
provider (`SCIM_TOKEN`), files in S3 (`S3_BUCKET`), an audit archive that cannot be rewritten (`AUDIT_BUCKET`), reading the EDMS (`EDMS_*`),
jobs through EventBridge and SQS (`EVENT_BUS`, `JOB_QUEUE_URL`), virus scans (`CLAMAV_HOST`), alerts to a chat (`ALERT_WEBHOOK_URL`).
Retention periods and legal holds are set on the page **Records**.

## Where things are

| Path | Holds |
|---|---|
| `lib/workflow.ts` | States, transitions, the 8 closure checks. No database or framework code |
| `lib/permissions.ts` | Who may do what |
| `lib/access.ts` | Project membership, customer isolation, audit writing |
| `lib/db.ts` | Every query runs as a named user; row-level security does the rest |
| `lib/comments.ts`, `crs.ts`, `projects.ts`, `import.ts`, `register.ts`, `edms.ts`, `export.ts`, `exports.ts`, `report.ts`, `work.ts` | Services |
| `lib/ai.ts`, `llm.ts`, `classifier.ts`, `embeddings.ts`, `references.ts` | Assistant: gateway, language model, classifier, search, document sources |
| `lib/jobs.ts`, `queue.ts`, `notify.ts` | Background jobs, notifications and reminders, written with the change that causes them; EventBridge and SQS when set up |
| `lib/governance.ts` | Retention, legal holds, audit archive |
| `lib/auth.ts`, `oidc.ts`, `scim.ts`, `session.ts` | Sign-in, single sign-on, accounts from the identity provider |
| `lib/pdf.ts`, `ocr.ts`, `files.ts`, `scan.ts` | Reading PDFs and scans, uploads, virus scan |
| `lib/metrics.ts`, `monitor.ts` | Figures and alerts |
| `scripts/backup.sh`, `scripts/worker.ts` | Backups, background worker |
| `infra/`, `.github/workflows/` | Terraform for AWS, checks on every change, deployment |
| `db/schema.sql`, `db/migrations/` | Tables, append-only triggers, limited app role, row-level security |
| `app/api/[...path]/route.ts`, `app/api/scim/` | Every API route in one table; account provisioning |
| `app/(app)/`, `components/` | Screens |
| `data/` | Training and test sets, trained classifier, measurements |
| `docs/` | Start with [handover.md](docs/handover.md): it lists the others and what is known to be missing |

## How we read the proposal where it is unclear

- Section 9.1 states, not Figure 4.
- A returned approval goes back to Response drafted. An author cannot approve their own response or decision.
- Clarification, decision and action can be skipped with a recorded reason.
- Knowledge is reused only within the same customer, the same discipline and current document revisions (11.2, 12.3), and not from
  another project's different package. More of these readings, with reasons: [docs/decisions.md](docs/decisions.md).
- Exceptional states can be entered from any open state. Superseded comments cannot be reopened; the new copy continues.
- Customers see comments, clarifications, approved responses and published sheets.
- The platform keeps a text copy of approved documents for the assistant only. The EDMS still owns the documents (8.1).
