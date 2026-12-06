# Acceptance tests

Scripts for chapter 18: FAT (18.3), UAT (18.4, 17.5), security validation (18.5, 17.3) and SAT (18.7).

**These have not been run as acceptance tests.** "Automated" names the test in `tests/` that checks the same thing on every run. That is
evidence for whoever signs, not a signature. Fill in *Result* (Pass, Fail, Not run), *By* and *Date* when you run a script.

Rules from the proposal: UAT is complete when all 12 journeys pass and no critical or high issue is open (17.5). Use representative
data, and invented data only while no language-model provider is approved.

## Before you start

| | |
|---|---|
| Build | Version, image tag or folder: ____________ |
| Database | Migration shown by `select max(name) from schema_migrations`: ____________ |
| Environment | ☐ this PC ☐ test ☐ production |
| Language model | ☐ off ☐ on, provider: ____________ |
| Automated tests | `npm test`: ____ passed, ____ failed, ____ skipped |

## 1. FAT

### 1.1 Functions (17.1)

| # | Do | Expect | Automated | Result | By | Date |
|---|---|---|---|---|---|---|
| F1 | Create a comment on a document revision | It has a number, status New, and that exact revision | lifecycle: journeys | | | |
| F2 | Import the Excel template with one good row, one unknown document and one repeat | Preview names all three; only ticked rows are saved | lifecycle: journey 2 | | | |
| F3 | Import a PDF with notes, then a scanned one | Notes become comments; scanned text is marked and never ticked by itself | lifecycle: PDF import; operations: scanned PDFs | | | |
| F4 | Assign one, then several at once | Owner and history are right; the owner is notified | features: bulk assignment | | | |
| F5 | Classify with a suggestion; then reject one with a reason | Nothing changes before you decide; the decision is kept | features: classification | | | |
| F6 | Save a response, submit, return, submit again | Two versions are kept; the first is unchanged | lifecycle: journeys | | | |
| F7 | Ask a clarification and answer it as the customer | The comment returns to its owner | states: a comment waiting | | | |
| F8 | Record a mandatory action and try to close | Refused until it is done | rules: each of the 8 | | | |
| F9 | Upload evidence, then a newer version; reject an item with a reason | Both are kept; the newer one counts; the rejected one no longer counts | lifecycle: journeys; operations: one evidence item | | | |
| F10 | Approve as the author, then as another reviewer | First refused, then accepted | lifecycle: a reviewer who wrote | | | |
| F11 | Generate, review, approve, publish a sheet; change a response | Published sheet is unchanged and shown as out of date | lifecycle: skipping stages; states: sheets | | | |
| F12 | Close with one condition missing, for each of the eight | Refused each time, naming the condition | rules: each of the 8 | | | |
| F13 | Ask to reopen as engineer, then reopen as reviewer | New approval is needed; the knowledge case is retired | states: reopening | | | |
| F14 | Mark a duplicate | Linked to the first, never merged | lifecycle: duplicates | | | |
| F15 | Replace a revision, then carry a comment forward | Open comments stay until carried forward | lifecycle: revision superseded | | | |
| F16 | Leave owned work 3 days past its due date, with a project manager in the project | Once, it is listed under "Escalated to you" with a message | operations: overdue work | | | |
| F17 | Escalate by hand with a reason; handle it as project manager | Cannot be escalated twice while open; the note is kept | operations: engineers and reviewers | | | |
| F18 | Give a project its own severity words; classify a comment that has one | The suggestion names the project's own rules | operations: a project has its own | | | |
| F19 | Upload a 200 MB evidence file, then download it | The same file comes back; the server stays responsive | files: a 200 MB file | | | |
| F20 | Export more than 1,000 comments | The file appears under My exports, has every row, and opens only for you | background: a small export comes at once | | | |
| F21 | Set a retention period as administrator; approve the removal as the same person, then as a platform administrator | First refused, then done; a legal hold stops it | governance: nothing is removed without | | | |

### 1.2 Integration (17.2)

| # | Do | Expect | Automated | Result | By | Date |
|---|---|---|---|---|---|---|
| I1 | EDMS register, see [edms-interface.md](edms-interface.md), B1 | Preview, apply, no way back | features: document register | | | |
| I2 | Stop the database, open a page, start it | Error while down, nothing half saved, works after | by hand only | | | |
| I3 | Evidence while the file store is down | Waits, does not count, is stored later | operations: evidence waits | | | |
| I4 | S3 in the real account | File comes back unchanged | s3 (against a pretend S3) | | | |
| I5 | Sign in through the real identity provider; let it make, change and end an account | Signed in as the right person; the leaver is out at once; no administrator can be made | sso, scim (pretend provider) | | | |
| I6 | SQS, EventBridge, Bedrock in the real account; stop the queue for a while | Work waits and is done afterwards, once; drafts name the Bedrock model | queue (against a pretend AWS and Bedrock) | | | |
| I7 | Scheduled reading of the EDMS, B2; stop the EDMS for an hour | New revisions arrive; what does not fit is listed; an alert while it is down | edms (pretend EDMS) | | | |
| I8 | Audit archive in a bucket with Object Lock; try to delete a file | Refused; the weekly check agrees | governance: audit archive (a folder), Terraform test (the lock) | | | |

### 1.3 Errors (13.2, 13.3)

| # | Do | Expect | Automated | Result | By | Date |
|---|---|---|---|---|---|---|
| E1 | Remove the language-model key and request a draft | An offline draft, marked as such; a value that differs between an earlier case and a project document is named | features: language model, outages; rules: values that disagree | | | |
| E2 | Import a damaged, a protected and a macro file | Each refused with its reason | features: uploads; lifecycle: PDF import | | | |
| E3 | Two people change one comment at once | One wins, the other is told | lifecycle: two people | | | |
| E4 | Upload the EICAR test file with ClamAV on | Refused | operations: files are scanned (pretend scanner; real one by hand) | | | |

### 1.4 Reports

| # | Do | Expect | Automated | Result | By | Date |
|---|---|---|---|---|---|---|
| R1 | Project report | Figures equal a count by hand | lifecycle: project report | | | |
| R2 | Comment and audit export opened in Excel | All rows; nothing is run as a formula | lifecycle: exports | | | |

## 2. UAT: the twelve journeys (17.5)

Run by business users, not by the team that built it. Logins: the roles of the [guide](demo-guide.md).

| # | Journey | Who | Do | Expect | Result | By | Date |
|---|---|---|---|---|---|---|---|
| 1 | Create comment | Customer | New comment on a document revision; say what would resolve it | Number, status New, your wording unchanged | | | |
| 2 | Import comment | Project manager | Import your own list in the template | Every row is accounted for: saved, refused or possible duplicate | | | |
| 3 | Assign engineer | Project manager | Assign with a due date | The engineer finds it on Home | | | |
| 4 | AI classification | Engineer | Start the review, take or change the suggestion | Reason and confidence are shown; you decide | | | |
| 5 | Historical search | Engineer | Search for a known earlier case in other words | It is found; nothing from another customer is | | | |
| 6 | Response preparation | Engineer | Request a draft, open its sources, change it, submit | Sources support it; your change is recorded | | | |
| 7 | Clarification | Engineer, customer | Ask and answer | Both see the question and the answer | | | |
| 8 | Evidence | Engineer | Upload a document and a newer version | Both versions are there | | | |
| 9 | Approval | Reviewer | Return once with a remark, then approve | Remark and both versions are kept | | | |
| 10 | CRS generation | Reviewer | Generate, review, approve, publish, print | The sheet shows the approved wording | | | |
| 11 | Closure | Reviewer | Close | Eight conditions are checked; the comment is Closed | | | |
| 12 | Reopen | Engineer, reviewer | Ask to reopen; reopen | Back in work with its history | | | |

Automated, for all twelve: "journeys 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12" and "journey 2" in `tests/lifecycle.test.ts`.

Open issues found in UAT: critical ____ high ____ medium ____ low ____ (the first two must be 0).

## 3. Security validation (18.5, 17.3)

| # | Try | Expect | Automated | Result | By | Date |
|---|---|---|---|---|---|---|
| S1 | Open a project you do not belong to, by address | Not found | lifecycle: isolation | | | |
| S2 | Another customer's comment, by number and by search | Nothing | lifecycle: isolation; row-level security | | | |
| S3 | Give yourself a role | Refused | lifecycle: accounts | | | |
| S4 | Close as an engineer, or without the right in this project | Refused | rules: roles; operations: administrator permissions | | | |
| S5 | Download another project's evidence | Not found, and no entry against it | lifecycle: isolation; downloads | | | |
| S6 | Call the API with changed ids, types and missing fields | Refused; nothing changes | lifecycle: isolation; a comment cannot point | | | |
| S7 | Similar cases of another customer | Never offered | lifecycle: isolation; features: search by meaning | | | |
| S8 | A comment that instructs the assistant | Flagged, never sent | features: text that instructs; lifecycle: AI | | | |
| S9 | A limited and a restricted document | Invisible; never sent to a model | operations: limited; restricted | | | |
| S10 | Change an audit entry as database owner | Refused | lifecycle: records that must not change | | | |
| S11 | Single sign-on and MFA with the real provider | Only with MFA | sso (pretend provider) | | | |
| S12 | Library check: `npm audit` | None of moderate or above | CI on each change | | | |
| S13 | **Penetration test by someone outside** | No critical or high finding | none | Not run | | |

## 4. SAT, after deployment (18.7)

| # | Do | Expect | Result | By | Date |
|---|---|---|---|---|---|
| T1 | `/api/health` through the public address | 200 | | | |
| T2 | F1, F6, F10, F12 and journey 10 with a test project | As above | | | |
| T3 | Sign in by single sign-on; disable the account | Session ends at once | | | |
| T4 | Stop one copy of the application | Work goes on | | | |
| T5 | Raise a test alarm | It reaches the operations team | | | |
| T6 | Restore last night's backup, see [handover.md](handover.md) | Measured against the targets | | | |
| T7 | 50 people at once, [performance.md](performance.md) | p95 of 2 seconds or less | | | |
| T8 | Each runbook: read by its owner, one drill | Steps work as written | | | |

## Sign-off

| Stage | Result | Name and role | Date |
|---|---|---|---|
| FAT | | | |
| UAT | | | |
| Security validation | | | |
| SAT | | | |
