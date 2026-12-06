# EDMS interface contract

**Draft for the EDMS owner.** Section 8.2 asks for this contract and says the product and API are not yet known (Appendix D). Part A is
what the platform needs from any EDMS. Part B is what is built: the controlled batch and the scheduled reading of 8.3, which both follow
Part A. Part C is what only the EDMS owner can settle. The scheduled reading was tried against a pretend EDMS only.

## A. What crosses the interface

One direction only: the EDMS tells, the platform reads. The platform never writes to the EDMS and never becomes a second source of
documents (8.1). It keeps references; text copies exist only for approved, current revisions that someone added for the assistant.

| Field (8.2) | Required | Form | Kept in | Rule |
|---|---|---|---|---|
| Document identifier | Yes, for a live interface | Text, unchanging, up to 200 characters | `documents.edms_id` | Compared first, so a renumbered document stays the same document. A register has none: there the number is the key |
| Document number | Yes | Up to 100 characters | `documents.number` | Unique in the project; upper and lower case are the same, by hand and in a register |
| Title, type, discipline | Yes | Up to 300 and 60 characters; discipline from the platform's list | `documents` | The EDMS wins on every synchronization |
| Revision identifier | Yes, for a live interface | Text, unchanging, up to 200 characters | `revisions.edms_id` | As for the document identifier |
| Revision number | Yes | Up to 20 characters | `revisions.rev` | Unique in the document, upper and lower case are the same. A new one becomes current; the one before becomes superseded |
| Effective date | No | `YYYY-MM-DD` | `revisions.effective_date` | |
| Approval status | No | `Approved` or `For review` | `revisions.approval_status` | Only approved and current revisions are sources for the assistant |
| Project identifier | Yes | The platform's project code | `projects.code` | Unique, upper and lower case are the same. With a register, the project is chosen by the person who uploads; the live interface is asked for one project by its code |
| Document URL or reference | No | Up to 500 characters | `documents.edms_url` | Shown, never opened by the server |
| Security classification | No | `Public`, `Internal`, `Confidential`, `Restricted` | `documents.security_class` | Empty leaves it as it is; a new document becomes Internal |
| Synchronization timestamp | Set by the platform | Date and time, UTC | `revisions.synced_at` | |

### Rules that hold in every mode

1. **Nothing is rewritten silently (8.4).** When revision C arrives, from the EDMS, a register or by hand, comments on B stay on B, and the people of the project are told how many are affected.
2. **No way back.** A revision that was replaced cannot become current again.
3. **Same input, same result.** Sending the same data twice changes nothing.
4. **All or nothing.** A batch that contains an error in a chosen row changes nothing.
5. **Every synchronization is recorded** with who or what sent it, a SHA-256 of what was sent, and the rows applied.
6. **The workflow never waits (8.5).** Without the EDMS, work continues on the last known revisions.
7. **Limited documents stay limited.** Synchronization cannot open one to more people.
8. **A security class goes down only by a project manager**, by hand, in a register they import, or through a connector whose account is one. Otherwise the row is refused with its reason.

### Errors

| Case | Answer |
|---|---|
| A required field is missing, too long or not in the list | The row is refused with its reason; the others can go on |
| Unknown project | The whole call is refused |
| Revision older than the current one | The row is refused |
| The same document twice in one batch | The second row is refused |
| The EDMS does not answer, or answers nonsense | Nothing changes. Tried again after 1, 2, 4 and so on up to 60 minutes; an alert opens after the third failure. The last good reading and the error are on the project page |

## B1. Built: controlled batch

| | |
|---|---|
| How | Excel register, `.xlsx`, up to 10 MB and 2,000 rows, uploaded on the project page |
| Columns | Document Number, Title, Type, Discipline, Revision, Effective Date, Approval Status, EDMS Reference, Security Classification. The template is on that page |
| Who | Project manager or reviewer of the project |
| Steps | Upload, see every change before it is made (new document, new revision, update, no change, error), choose, apply |
| Safety | The file is scanned, its type checked, formulas read as values, and it is read again when applied |
| Record | Audit entry `SYNC` |
| Checked by | `tests/features.test.ts` "document register", `tests/operations.test.ts` "comment type, package and security class" |

## B2. Built: scheduled reading

Off until `EDMS_URL`, `EDMS_TOKEN` and `EDMS_USER` are set ([.env.example](../.env.example)).

| | |
|---|---|
| Request | `GET {EDMS_URL}/documents?project={code}`, then the same with `&cursor={next}` until `next` is null |
| Authentication | `Authorization: Bearer {EDMS_TOKEN}`. HTTPS only, redirects are not followed |
| Answer | JSON: `{"items": [...], "next": "text or null"}`, at most 10 MB a page and 20,000 documents for a project. Always the whole list |
| One item | `documentId`, `revisionId`, `number`, `title`, `type`, `discipline`, `revision`, `effectiveDate`, `approvalStatus`, `url`, `security`: the fields and rules of Part A, the current revision only |
| How often | Every 15 minutes for each project (`EDMS_SYNC_MINUTES`), by a background worker, and when a reviewer or project manager presses **Read it now**. Pressed during a reading, it reads again at once after it. Refused when the connector's account is not in the project |
| With whose rights | Those of the account `EDMS_USER`: only projects it belongs to, as a project manager or reviewer. What it may not see, such as a limited document, is left out and stays limited |
| A row that does not fit | Is left out and listed on the project page with its reason; the others are taken over |
| A document that is no longer listed | Stays as it was (question 7) |
| Record | Audit entry `SYNC` with the SHA-256 of what was read, only when something changed |
| Checked by | `tests/edms.test.ts` |

```json
{
  "items": [
    { "documentId": "4711", "revisionId": "4711-3", "number": "NG-SUB-00-E-001", "title": "Single line diagram", "type": "Drawing",
      "discipline": "Electrical", "revision": "C", "effectiveDate": "2026-11-30", "approvalStatus": "Approved",
      "url": "https://edms.example/4711", "security": "Internal" }
  ],
  "next": null
}
```

## C. To be settled by the EDMS owner

| # | Question | Why it matters |
|---|---|---|
| 1 | Product, version and API: can it offer Part B2 as it is, or through a small adapter? | Decides everything below |
| 2 | Mode: schedule or batch are built; events (8.3) are not | Events need a receiver with signature checks |
| 3 | Unchanging identifiers for documents and revisions | Without them a renumbered document splits in two |
| 4 | Authentication between the systems, network path | Service identity in the enterprise directory; no shared password |
| 5 | Which status values exist and how they map to approved and for review | Decides what the assistant may quote |
| 6 | Which classification values exist and how they map to the four above | Decides what may reach a language model |
| 7 | How the EDMS says that a document was withdrawn | Not covered by 8.2. Today a withdrawn document simply stays as it was |
| 8 | Volumes, rate limits, maintenance times | Sizing and retry times |
| 9 | Who may see which document in the EDMS | Should it follow into the platform's limited access? |

### When it is settled

If the EDMS or an adapter in front of it can answer Part B2, set the three variables and nothing is left to write. Otherwise change
`fetchAll` and `row` in `lib/edms.ts` to its API: comparing, refusing, applying and recording stay the same. Then run the scripts I1 and I7
in [acceptance-tests.md](acceptance-tests.md) against the EDMS test system.
