# Workflow configuration

Section 9.4 asks that the difference between mandatory and configurable closure conditions is documented in the approved workflow
configuration. This is that document, **as built and not yet approved**: the Business Process Owner decides (Appendix D, "Mandatory
versus configurable closure conditions").

## Closure conditions

| Condition (9.4) | Kind | Who changes it |
|---|---|---|
| An authorized reviewer closes | Mandatory | Nobody. The right itself is given per project under "Users and access" |
| An approved response exists | Mandatory | Nobody |
| Mandatory evidence is present | **Configurable** | Administrator, per customer or project |
| Mandatory actions are complete | Mandatory | Nobody. Whoever records an action says whether it is mandatory |
| Required clarification is resolved | Mandatory | Nobody |
| Governing document, specification or reference is recorded | **Configurable** | Administrator, per customer or project |
| A valid closure reason is given (10 characters or more) | Mandatory | Nobody |
| The CRS is approved or published | **Configurable** ("where required") | Administrator, per customer or project |

Everything is required until an administrator says otherwise. A project follows its customer unless it has conditions of its own.
Each change needs a reason and is in the audit trail with the old and the new conditions. A change applies at once, also to comments
that are already open. Where the reference is not required and none was given, the closure records "Not required".

## Administrator permissions (4.3)

What administrators may do with engineering records is set by the platform administrator on the status page, never by administrators
themselves.

| Permission | At the start | Contains |
|---|---|---|
| Read | On | Read and export records of the projects they belong to |
| Create | Off | Create comments, register documents |
| Edit | Off | Assign comments; edit, close and reopen projects |

Approving, closing, reopening, deciding and reviewing knowledge are not on the list and cannot be given to an administrator.

## Documents (8.2, 10.4, 12.3)

| Setting | Values | Who | Effect |
|---|---|---|---|
| Security class | Public, Internal, Confidential, Restricted | Project manager | Shown on the document, its comments and exports. **Restricted**: no text of the document or its comments is sent to a language model, and it is a source only for its own comments |
| Limited access | Off, or a list of people | Project manager | Only the people listed, the project's managers and its auditors see the document, its comments, evidence, sheets, search results and audit entries. It is refused while someone who is not listed has open work on it |

Public, Internal and Confidential are labels: they have no rules of their own, because the proposal gives none. Their meaning is for
the organization to set.

## Severity and priority (Table 7)

Set by the project manager on the project page, with a reason; kept in the audit trail. A project without its own rules follows the
general ones. They only change what is **suggested**; a person decides.

| Rule | At the start (general rules) |
|---|---|
| Words for Critical and for Major | The lists in `lib/text.ts`, shown on the project page |
| Days to the due date for Urgent, High, Medium | As shown on the project page |
| Least priority of a Critical or Major comment | As shown on the project page |

## Escalation (Table 2)

| Rule | Value | Who changes it |
|---|---|---|
| Work with an owner that is overdue goes to the project's managers | `ESCALATE_DAYS`, 3 days after the due date, once for each date | Operations, with the Business Process Owner |
| Engineers and reviewers escalate by hand | With a reason, one open at a time for a comment | Mandatory |
| A project manager handles it | With a note | Mandatory |

An escalation changes no status, owner or date. Work without an owner is not escalated: it is on the project manager's list already.
That list also holds work whose owner, or the assignee of an open action, was disabled or left the project.

## Earlier cases the assistant may use (11.2)

Same customer, same discipline, closed, approved for reuse, current revision. **Package:** another project's case is left out when both
packages are stated and differ. The same project, or a package nobody stated, is never ruled out (ADR-012 in [decisions.md](decisions.md)).

## Other settings

| Setting | Where | At the start |
|---|---|---|
| Reminders before a due date | `REMIND_DAYS` | 3 days |
| AI thresholds (10.2) | `AI_HIGH_CONFIDENCE`, `AI_MIN_CONFIDENCE`, `AI_TOP_K` | 0.85, 0.70, 5 |
| Evidence needed for one comment | On the comment, by a reviewer or project manager, with a reason; also after approval (decision 2) | Required |
| Retention periods (21.2) | Page Records, by an administrator, with a reason; removal approved by someone else | None: everything is kept |
| Legal holds (21.3) | Page Records, by an administrator, with a reason to place and to release | None |
| Largest evidence file | `MAX_UPLOAD_MB` | 250 MB |
| Reading the EDMS | `EDMS_SYNC_MINUTES` | Off; 15 minutes when on |

## Decisions the team took and kept

1. A customer's "not accepted" does not block closing.
2. The evidence rule of a comment can change after approval.
3. Comments can be added to superseded revisions.
4. Where a project needs an approved or published sheet (14.3), a comment may be closed once its sheet is approved, before it is
   published. That sheet is then the record of the closure: it can no longer be withdrawn or replaced by a new version, only published.

## Other rules of the workflow

| Rule | Why |
|---|---|
| Nobody submits a response for approval when nobody else in the project may approve it | It would wait for ever. A project manager may approve only with "may approve" in the project |
| A response is not approved while one of its evidence files still waits for the file store | The approval would point at a file that may never arrive |
| A reopen request is answered once: reopened, or declined with a reason. A new one may follow an answer | The person who asked is told either way |
| Reopening clears the old due date and the duplicate it pointed at | Whoever assigns it again sets a new date |
| "Superseded" only for a comment on a revision that was replaced | On the current revision, nothing supersedes it: withdraw it or mark it a duplicate |
| A duplicate points at a comment that is not itself a duplicate, withdrawn, superseded or removed, and never forms a chain | One original for each issue |
| Carrying forward keeps the owner (while they can still do the work), the category, the evidence rule and the open actions | What was decided about the work is not lost |

How a change to any of this is approved: [change-management.md](change-management.md).
