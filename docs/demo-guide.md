# Demo guide (about 12 minutes)

Before:

1. Docker Desktop is running. Then `npm run db:up`, `npm run dev`, open http://localhost:3000. The demo project is loaded once, with `npm run db:demo`.
2. `docker compose run --rm backup once`. What you do in a rehearsal stays; runbook 7 brings this backup back.
3. Four browser profiles: Engineer, Reviewer, Customer, Project manager. Tabs of one profile share one sign-in. The other roles have a button on the sign-in page.
4. A small PDF to upload. The PC plugged in and not going to sleep.
5. Internet for the language model. Without it everything works, with simpler drafts.

| # | Who | Do | Say |
|---|---|---|---|
| 1 | Project manager | Home | Everyone opens the app and sees what needs them: escalated, overdue, no owner |
| 2 | Customer | New comment on **NG-SUB-02-EL-SLD-001 Rev A**: "Busbar withstand rating is not adequate for the fault level." Fill in what would resolve it | Every comment belongs to one exact revision. Try the same text twice: it warns and never merges. (Rehearsed here before? Use other words, or the first one warns too) |
| 3 | Project manager | Comments, project NG-SUB-02, tick the new one and another, assign to Demo Engineer with tomorrow as due date (Home lists the six most urgent) | Bulk assignment; the engineer is notified and finds it on Home |
| 4 | Engineer | Open it, start review, suggest classification | Two classifiers vote. The confidence is how often they were right in testing, not what a model claims |
| 5 | Engineer | Draft a response | It quotes the approved specification first and an earlier case second. Open the sources. Change a word and take out the marks such as [D1], because the customer reads this text: it is recorded as modified |
| 6 | Engineer | Ask for clarification; as Customer, answer it; as Engineer, mark it resolved | The customer sees questions and approved responses only |
| 7 | Engineer | Go to evidence (say why decision and action are skipped), upload a PDF, submit | Look at the line: skipped stages are visible for ever |
| 8 | Reviewer | Home, approve | The author could not have approved it |
| 9 | Reviewer | Resolution sheets: generate, review, approve, publish, print | A published version is locked in the database itself |
| 10 | Reviewer | Close: eight checks | Open the comment once before step 9: the list names what is missing and there is no button |
| 11 | Reviewer | Knowledge | The closed case is only a draft. The assistant ignores it until a reviewer approves it |
| 12 | Auditor | Audit trail | Every step, including downloads. Nobody can change it |
| 13 | Platform administrator | System status, then Records | Health, jobs, AI figures. No access to any record. Nothing is ever removed by a clock alone: a period, a hold, a second person |

Good questions to be ready for:

- **What if the AI is down?** Empty the key in `.env.local` and restart: everything still works with simpler drafts.
- **Can one customer see another's data?** Sign in as "Engineer, other customer": only that customer's one comment. The database refuses even if the app code had a bug.
- **How accurate is the AI?** See `docs/ai-evaluation.md`. Say clearly that the test set is synthetic.
- **How big can it get?** Measured at 1,000 projects, 100,000 documents and 100,000 comments with 50 people: `docs/performance.md`.
- **How long is data kept?** For ever, until Records / Legal sets a period. Removal then needs a second person, and a legal hold stops it.
- **How does it fit our EDMS and our sign-in?** `docs/edms-interface.md` B2, single sign-on and account provisioning are built and tested against pretend ones.
- **What is missing?** See `docs/requirements-status.md`.
