# Data model as built

After migration 021. A test fails when a table is missing here (`tests/lifecycle.test.ts`). The tables themselves are in
`db/schema.sql` and `db/migrations/`. Where this differs from Figure 3 of the proposal, this is what exists.

## Engineering records (Figure 3, section 7)

Every table has the primary key `id` (an integer the database counts up), except `crs_items`, whose key is the sheet and the comment
together. The keys are drawn below with each entity; `PK` is the primary key, `FK` a foreign key. Columns that say which person did
something (`created_by`, `user_id`, `approved_by` and so on) all point at `users` and are left out. Also not drawn as lines, because the
line through the table in between says the same: `comments` to `documents` and `projects`, `crs` and `notifications` to `projects`,
`reference_chunks` to `projects` and `revisions`. They are kept so that access rules and traceability need no detour. Several foreign keys
of `comments` are composite: `(revision_id, document_id)` must be a revision of that document, `(document_id, project_id)` a document of
that project, and `(project_id, customer_id)` a project of that customer (rule 1 below).

Three entities of Figure 3 have no table of their own:

| Figure 3 | Where it is |
|---|---|
| Classification | The columns `category`, `severity`, `priority` of `comments`. Each change is in `audit_log`; a suggested one is an `ai_records` row of kind `CLASSIFY` with the person's decision |
| Closure | `closures`: who closed, the response version it closed with (`response_id`), the reason and the governing reference |
| AI provenance | `ai_records`: model, prompt version, sources, confidence, reason, and who accepted, changed or rejected it. A response drafted from one keeps `responses.ai_record_id` |

```mermaid
erDiagram
  customers {
    int id PK
  }
  projects {
    int id PK
    int customer_id FK
  }
  documents {
    int id PK
    int project_id FK
  }
  revisions {
    int id PK
    int document_id FK
  }
  comments {
    int id PK
    int customer_id FK "with project_id"
    int project_id FK "with document_id"
    int document_id FK "with revision_id"
    int revision_id FK
    int responsible_id FK "users"
    int duplicate_of FK "comments"
    int carried_from FK "comments"
    text category "classification"
    text severity "classification"
    text priority "classification"
  }
  status_history {
    int id PK
    int comment_id FK
  }
  responses {
    int id PK
    int comment_id FK
    int ai_record_id FK "AI provenance"
  }
  response_feedback {
    int id PK
    int response_id FK
  }
  clarifications {
    int id PK
    int comment_id FK
  }
  decisions {
    int id PK
    int comment_id FK
  }
  actions {
    int id PK
    int comment_id FK
    int assignee_id FK "users"
  }
  evidence {
    int id PK
    int comment_id FK
    int revision_id FK
  }
  approvals {
    int id PK
    int comment_id FK
    int response_id FK
  }
  closures {
    int id PK
    int comment_id FK
    int response_id FK
  }
  reopen_requests {
    int id PK
    int comment_id FK
  }
  escalations {
    int id PK
    int comment_id FK
    int action_id FK
  }
  comment_links {
    int id PK
    int comment_a FK
    int comment_b FK
  }
  crs {
    int id PK
    int project_id FK
    int revision_id FK
  }
  crs_items {
    int crs_id PK, FK
    int comment_id PK, FK
    int response_id FK
  }
  customers ||--o{ projects : "has"
  projects ||--o{ documents : "references"
  documents ||--|{ revisions : "has, one of them current"
  revisions ||--o{ comments : "is commented on"
  comments ||--o{ status_history : "moves through"
  comments ||--o{ responses : "is answered by versions"
  responses ||--o{ response_feedback : "customer verdict"
  comments ||--o{ clarifications : ""
  comments ||--o{ decisions : ""
  comments ||--o{ actions : ""
  comments ||--o{ evidence : "versions"
  revisions ||--o{ evidence : "belongs to"
  comments ||--o{ approvals : ""
  responses ||--o{ approvals : "the version approved"
  comments ||--o{ closures : ""
  responses ||--o{ closures : "the version it closed with"
  comments ||--o{ reopen_requests : ""
  comments ||--o{ escalations : ""
  actions ||--o{ escalations : "late action"
  comments ||--o{ comment_links : "related"
  comments |o--o{ comments : "duplicate of, carried forward from"
  revisions ||--o{ crs : "versions"
  crs ||--|{ crs_items : "fixed when generated"
  comments ||--o{ crs_items : ""
  responses ||--o{ crs_items : "the version shown"
```

## Assistant and knowledge (chapters 10 and 11)

```mermaid
erDiagram
  ai_records {
    int id PK
    int comment_id FK
    text model "AI provenance"
    text prompt_version "AI provenance"
    jsonb sources "AI provenance"
    text decision "accepted, modified or rejected"
  }
  projects ||--o| edms_sync : "is read by"
  comments ||--o{ ai_requests : "asked for"
  ai_requests |o--o| ai_records : "answered by"
  comments ||--o{ ai_records : "suggestions and decisions"
  ai_records |o--o{ responses : "drafted from"
  comments ||--o{ knowledge : "closed case"
  revisions ||--o{ knowledge : "valid while current"
  revisions ||--o{ reference_files : "text copy for the assistant"
  reference_files ||--|{ reference_chunks : "passages with vectors"
  projects ||--o{ knowledge : ""
  projects ||--o{ reference_files : ""
```

## People, access and operation

```mermaid
erDiagram
  customers |o--o{ users : "a customer login belongs to one"
  users ||--o{ sessions : ""
  projects ||--o{ project_members : ""
  users ||--o{ project_members : "role per project"
  documents ||--o{ document_access : "limited documents"
  project_members ||--o{ document_access : ""
  users ||--o{ notifications : ""
  comments |o--o{ notifications : "about"
  users ||--o{ reminders : ""
  projects |o--o{ audit_log : ""
  evidence ||--o| pending_uploads : "waits for the file store"
  users ||--o{ jobs : "queued by"
  users ||--o{ exports : "asked by"
  users |o--o{ settings : "changed by"
  users |o--o{ retention_rules : "set by"
  retention_rules ||--o{ dispositions : "proposes"
  dispositions ||--o{ files_to_remove : ""
  projects |o--o{ legal_holds : ""
  customers |o--o{ legal_holds : ""
  audit_archives |o--o| audit_archives : "follows"
```

## Every table

| Table | Holds | Never |
|---|---|---|
| `customers` | Customer and its closure conditions | |
| `projects` | Project, its own closure conditions, its own severity and priority rules | Changes its code or customer |
| `project_members` | Who belongs to a project, and may approve or close there | |
| `users` | People, role, single sign-on identity, password hash | Stores a password in readable form |
| `sessions` | Hash of the session token, 8 hours | |
| `documents` | Reference to an EDMS document: number, title, type, discipline, address, security class, limited or not, optional `doc_category` and `precedence_rank` override | Holds the document itself |
| `project_doc_categories` | Configurable per-project `doc_category` names and `precedence_rank` ordering (lower number = higher precedence) | Hardcodes categories or ranks |
| `revisions` | Revision, current or superseded, approval status in the EDMS, effective date, when it was synchronized | |
| `document_access` | Who may see a limited document | |
| `comments` | Comment, its one document revision, classification, owner, due date, status | Is deleted; changes its original text (an approved removal replaces it by a marker, for good) |
| `status_history` | Every status move with reason | Changes |
| `workflow_transitions` | The allowed moves, filled from `lib/workflow.ts` | |
| `responses` | Response versions with disposition | Changes its text |
| `response_feedback` | Customer's verdict on an approved version | |
| `clarifications`, `decisions`, `actions` | What the stages of the same name need | |
| `escalations` | What was passed to the project manager, by whom or by the system, and what was decided | Changes its reason; is handled twice |
| `evidence` | File name, size, SHA-256, random storage name, version | Is overwritten |
| `pending_uploads` | A file that waits for the file store | |
| `approvals`, `closures` | Who approved or closed, with remarks and reference | Change |
| `reopen_requests` | Who asked to reopen and why; who declined it and why | Change, except to be declined once |
| `comment_links` | Related comments, with reason | |
| `crs`, `crs_items` | Resolution sheet versions with a fixed snapshot | Change once published or withdrawn |
| `ai_records` | Suggestion, confidence, sources, model, prompt version, and the person's decision | |
| `knowledge` | Closed case for reuse: draft, reviewed, approved or retired, with vector | Keeps its vector when retired |
| `reference_files`, `reference_chunks` | Text copy of an approved document and its passages with vectors | Keep their vectors when removed |
| `extracted_references` | Clause/section numbers and requirement IDs extracted during ingestion, with raw + normalized forms and page numbers | Opens for customers or unauthorized limited-document users |
| `conflict_assessments` | Cross-document numeric conflicts with precedence status (`superseded` or `ambiguous_equal_rank`), citations, human decision (`pending`, `accepted`, `modified`, `rejected`), and target CRS links | Mutates a published CRS snapshot |
| `template_mappings` | Reusable Excel CRS template mappings per project/customer with header range, column map JSON, revision-sheet config JSON, and stored original `.xlsx` key | Hardcodes sheet names, column letters, or customer layouts |
| `audit_log` | Every change, sign-in, download and export | Is changed or deleted by any statement, the database owner's included. Only someone who first removes the trigger could |
| `audit_archives` | Files of audit entries, each with its SHA-256 and that of the file before it | Follows two archives; is followed by two |
| `retention_rules` | Months after which a kind of data may be removed; empty: kept | Has a rule for the audit trail, open comments or published sheets |
| `legal_holds` | What must not be removed, why, and who released it | |
| `dispositions`, `files_to_remove` | Proposed removals with the exact records proposed, who decided and why; stored files still to be removed | Are decided by the person who set the period; remove other records than were proposed |
| `notifications`, `reminders` | Messages, and which reminders went out | |
| `jobs` | Background work, saved with the change that causes it | |
| `ai_requests` | A suggestion that was asked for: by whom, waiting, done or failed | |
| `edms_sync` | Where each project stands with the EDMS: next read, last good one, failures, what was not taken over, when someone asked to read it now | Opens for anyone outside the project, or for customers |
| `exports` | A large export: who asked, the file, its SHA-256, the projects in it, until when | Opens for anyone else, or after its owner left one of its projects |
| `alerts` | Operational alerts | Holds engineering data |
| `ingestions` | One row for each file taken in, refused or failed: kind and outcome only | Holds file names |
| `llm_calls` | Each call to the language model for 30 days: when, how long, whether it failed and why (16.1) | Holds what was sent or answered |
| `uptime` | Minutes of each day with a web server that reached the database | |
| `settings` | Administrator permissions, time of the last backup and of the last restore test | |
| `schema_migrations` | Which migrations were applied | |

## Rules the database itself enforces

1. **Traceability (7.4).** A comment carries customer, project, document and revision, and composite keys make it impossible to combine
   the wrong ones: not a revision of another document, not a document of another project, not a project of another customer.
2. **Isolation (12.3).** Row-level security on every table with project data. A connection without a person sees nothing.
   Only `customers`, `jobs`, `sessions` and `schema_migrations` have none; they hold no engineering data, and the app role has only
   the rights it needs there.
3. **Immutability (14.2, 14.5).** Audit and history are append-only by trigger. The app's role has no right to change responses,
   evidence files, original comment text or published sheets.
4. **Workflow (9).** A status can only move along `workflow_transitions`.
5. **One of each.** One current revision per document, one approved response per comment, one open escalation by hand per comment.

## Trace of one comment, as an example

Document revision → comment → status history → AI suggestion and decision → response version → clarification, decision, action →
evidence with SHA-256 → approval of that response version → sheet item with that version → closure with that version and its governing
reference → knowledge case → retired on reopening. Every one of these records points at the comment by a foreign key; approvals, sheet
items and closures also point at the exact response version. Each step is in the audit log.
