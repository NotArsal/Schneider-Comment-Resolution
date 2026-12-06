# Management of change

Section 18.8: every production change follows **request, impact assessment, approval, implementation, validation, release, audit**. The
platform records what was changed and by whom; the approval itself is the organization's and is written down here.

## What needs it

| Area (18.8) | Where it is in the platform | Approver (Table 15) | What the platform records |
|---|---|---|---|
| Engineering workflow rules | `lib/workflow.ts`; closure conditions on screen | Business Process Owner | Conditions: audit entry with old, new and reason. Transitions: release only |
| Document mappings | `lib/register.ts`, `lib/edms.ts` | EDMS Owner | Every synchronization, with SHA-256 |
| AI models | `AI_PROVIDER`, `BEDROCK_MODEL`, `GROQ_MODEL`, `AI_MODEL`, `data/` (classifier) | AI / Platform Owner | Model and classifier version with every suggestion |
| Prompts | `lib/llm.ts`, `lib/ai.ts` | AI Governance Owner | Prompt version with every suggestion |
| Embedding model | `lib/embeddings.ts` | AI / Platform Owner | Model name with every vector |
| Retrieval policy | `lib/ai.ts` | Engineering and AI Governance | Release only |
| Severity and priority rules | Project page, "Severity and priority" | Engineering and AI Governance | Audit entry with old, new and reason |
| Security configuration | `lib/permissions.ts`, policies in `db/`, single sign-on settings | Enterprise Security | Administrator permissions: audit entry. The rest: release only |
| Integrations | `EDMS_*`, `SCIM_TOKEN`, `OIDC_*`, `EVENT_BUS` and queues; [edms-interface.md](edms-interface.md) | EDMS Owner, Enterprise IAM, Platform Owner | What they change is in the audit trail. Their settings: release only |
| Production infrastructure | `infra/` | Platform Owner | Deployment workflow with required reviewers (never run) |
| Retention policy | Page Records; `audit_lock_mode` and `audit_lock_days` in `infra/` | Records / Legal Owner | Audit entry with old, new and reason; each removal with who proposed, approved and what. The lock: release only |

"Release only" means that the change is in the code of a release. Keep the form below with the release.

## How a change is checked

| Area | Least check before release |
|---|---|
| All | `npm run typecheck`, `npm test`, `npm run build` |
| Database | Back up, rehearse `npm run db:migrate` on a restored copy, compare row counts |
| AI model, prompt, embedding, retrieval | `npm run ai:evaluate`, `npm run ai:evaluate-drafts` (uses the language model), compared with [ai-evaluation.md](ai-evaluation.md). No critical factual error, no unauthorized retrieval |
| Security | The tests "isolation", "row-level security holds", "roles", and one attempt by hand |
| Infrastructure | `terraform test`, then a plan read by a second person |

## Form

```text
Change no.        MOC-____            Date
Requested by
Area (table above)
What and why

Impact            Users, data, security, AI answers, integrations, training, documents to update
Risk if not done
Way back          Previous release / restore of backup ____ / setting back
Emergency         yes / no  (approval afterwards, within ____ days)

Approved by       Name, role, date, conditions

Implemented by    Release or setting, date
Validated by      Checks run and their results, date
Released by       Environment, date
Audit             Audit entries or release note, closed by, date
```

## Register

Entries below are changes of the MVP that belong to these areas. **None has an approval yet.**

| No. | Date | Area | Change | Validated by | Approver |
|---|---|---|---|---|---|
| MOC-0001 | 3 Dec 2026 | Retrieval policy | Cases of another project with a different stated package are no longer used (ADR-012) | Test "another project's case for a different package is not used"; in the browser on a copy. `ai:evaluate` not run again: its set states no packages | |
| MOC-0002 | 3 Dec 2026 | Severity and priority rules | A project can have its own; without them nothing changes (ADR-013) | Test "a project has its own severity and priority rules"; in the browser on a copy | |
| MOC-0003 | 3 Dec 2026 | Engineering workflow rules | Work 3 days overdue is passed to the project manager (ADR-014). No status changes by it | Tests "overdue work goes to the project managers", "engineers and reviewers escalate by hand" | |
| MOC-0004 | 3 Dec 2026 | Engineering workflow rules | A reviewer can reject one evidence item with a reason; it no longer counts | Test "one evidence item can be rejected on its own" | |
| MOC-0005 | 3 Dec 2026 | Security configuration | Accounts from the identity provider (ADR-021). Off until `SCIM_TOKEN` is set | `tests/scim.test.ts` | |
| MOC-0006 | 3 Dec 2026 | Retention policy | Periods, holds, approved removal, audit archive (ADR-018, ADR-019). No period is set | `tests/governance.test.ts`; on a copy in the browser | |
| MOC-0007 | 3 Dec 2026 | AI models | Amazon Bedrock as a provider (ADR-006). Off until `BEDROCK_MODEL` is set | Test "Bedrock: the approved model answers in the asked form" | |
| MOC-0008 | 3 Dec 2026 | Integrations | Scheduled reading of the EDMS (ADR-022), jobs by EventBridge and SQS (ADR-005). Off until set | `tests/edms.test.ts`, `tests/queue.test.ts` | |
| MOC-0009 | 3 Dec 2026 | Embedding model | Same model on one thread (ADR-024) | Answers compared, load test | |
| MOC-0010 | 4 Dec 2026 | Engineering workflow rules | Gaps in the implicit state machines closed: a sheet goes out of date when evidence is rejected; an approved sheet that closed comments rely on is published, not withdrawn or replaced; nobody submits a response that nobody else may approve; nothing is approved while evidence waits for the file store; carrying forward keeps owner, category, evidence rule and open actions; a duplicate points at a living original; a reopen request can be declined with a reason, once; reopening clears the old due date; "Superseded" only on a replaced revision | `tests/faults.test.ts` and the tests named there | |
| MOC-0011 | 4 Dec 2026 | Security configuration | Platform administrators are made on the server only (`npm run platform-admin`); the last one, and the last administrator, cannot be disabled; a disabled account leaves its projects and gets none back when enabled; only a project manager lowers a security class, by hand or by register | `tests/faults.test.ts`, `tests/lifecycle.test.ts` | |
| MOC-0012 | 4 Dec 2026 | Retention policy | A removal takes the very records that were proposed, and never an account that still owns open work | `tests/governance.test.ts` | |
| MOC-0013 | 4 Dec 2026 | Integrations | "Read it now" pressed during a reading reads again at once; refused when the connector's account is not in the project. A file is kept when the answer of the database was lost | `tests/edms.test.ts`, `tests/faults.test.ts` | |
| MOC-0014 | 4 Dec 2026 | Security configuration | Without a proxy of our own (`TRUSTED_PROXIES=0`) `X-Forwarded-For` is no longer believed: the audit log says "direct", and all callers share one sign-in limit (the lock per account stays). The app's database connections have time limits (migration 019). A long background job says every minute that it is alive, and a web server told to stop hands its jobs back | `tests/inspection.test.ts`; over HTTP on this PC | |
