# End-to-End Continuous Demonstration Video Script (All Users)

This document is the complete, continuous demonstration script for the **Schneider Electric Engineering Comment Platform**, covering **every user account and role** from start to finish in a single uninterrupted walkthrough.

The companion Playwright script [`scripts/demo-video.mjs`](../scripts/demo-video.mjs) drives this exact sequence in one continuous browser session and records the full demonstration video (`.webm` and optional `.mp4`).

---

## Cast of Users (All 9 Seeded Accounts)

| Order | Login | Display Name | Role | What They Demonstrate |
|---|---|---|---|---|
| 1 & 3 | `pm@demo.test` | Demo Project Manager | Project Manager | Portfolio KPIs, project & document setup, bulk comment triage & assignment |
| 2, 6 & 9 | `customer@demo.test` | Northgrid Consultant | Customer | Raising a revision-bound comment, answering clarifications, viewing published CRS |
| 4 & 7 | `engineer@demo.test` | Demo Engineer | Engineer | Review, AI classification & drafting, clarification, skipping optional stages, evidence upload, approval submission |
| 5 | `engineer2@demo.test` | Second Engineer | Engineer | Secondary engineer login via email/password and independent assigned work queue |
| 8 | `reviewer@demo.test` | Demo Reviewer | Reviewer (may close) | Four-eyes approval, CRS generation/approval/publication, 8-check closure, Knowledge Library review |
| 10 | `auditor@demo.test` | Demo Auditor | Auditor | Read-only overview and immutable append-only UTC audit trail |
| 11 | `admin@demo.test` | Demo Administrator | Administrator | Users, roles, project permissions, closure conditions, retention & legal holds |
| 12 | `platform@demo.test` | Platform Administrator | Platform Administrator | System health, AI benchmarks, administrator permission toggles, dual-control records |
| 13 | `outsider@demo.test` | Helio Engineer | Engineer (other customer) | Multi-tenant customer isolation enforced by PostgreSQL Row-Level Security |

---

## Continuous Scene-by-Scene Script

### Scene 1 — Sign-In & Project Manager Portfolio Overview (`pm@demo.test`)
- **Screen**: `/login` → `/` → `/projects` → `/projects/<NG-SUB-02>`
- **On-Screen Actions**:
  1. Start on the Sign-in page showing the Schneider Electric Engineering Comment Platform and all 8 quick demo roles plus standard email/password sign-in.
  2. Click **Project manager**.
  3. Inspect **My Work** (`/`): review the urgent work queue, top KPI tiles (Open, Overdue, Unassigned, Waiting for approval, Open clarifications, Average days to close), **Comments by status** bars, **Projects** summary, and **AI suggestions** grounding metrics.
  4. Open **Projects** (`/projects`) and click **NG-SUB-02 (Harbor Substation Extension)**.
  5. Inspect **Documents and revisions** tab (`?tab=documents`), showing revisions (`Rev A`), EDMS approval badges, and `AI copy` status (`In use` for `NG-SUB-02-EL-SPE-010` and `NG-SUB-02-IC-SPE-011`).
  6. Inspect **Reports** tab (`?tab=report`), showing live status/discipline/owner breakdowns and Excel export.
  7. Click **Sign out**.
- **Narration**:
  > "Welcome to the Schneider Electric Engineering Comment Platform — a controlled workflow for engineering review comments, from initial comment on an exact document revision to published resolution sheet and auditable closure. Let's sign in first as the **Project Manager**."
  > "Every role lands on **My Work**, tailored to what needs attention right now: escalated items, overdue comments, and unassigned work, alongside live status bars and AI grounding figures. Inside project **NG-SUB-02 (Harbor Substation Extension)**, the Project Manager tracks registered documents, exact revisions, and approved EDMS specifications that the AI assistant is permitted to quote, plus real-time project reports."

---

### Scene 2 — Customer Raises a Revision-Bound Comment (`customer@demo.test`)
- **Screen**: `/login` → `/` → `/comments/new` → `/comments/<newId>`
- **On-Screen Actions**:
  1. Click **Customer** (`Northgrid Consultant`).
  2. Notice the simplified external navigation: no internal **Library**, no **Administration** section, and no **AI suggestions** panel.
  3. Click **New comment**.
  4. Choose Document revision **NG-SUB-02-EL-SLD-001 Rev A**.
  5. Enter Comment text: *"Busbar short-time withstand rating of 31.5 kA on Switchgear Bus Section A appears lower than the 40 kA fault level specified for the 33 kV switchroom."*
  6. Enter Proposed resolution: *"Confirm 40 kA for 1 second withstand rating on the single line diagram and provide fault calculation."*
  7. Select Discipline **Electrical**, Location **Sheet 2, Bus Section A**, Due date **+5 days**, Package **33 kV Switchgear**, Comment type **Requirement**.
  8. Click **Create comment**. The comment opens at status **New** with the lifecycle diagram at step 1.
  9. Click **Sign out**.
- **Narration**:
  > "Now let's switch to the **Customer** (`Northgrid Consultant`). Notice the customer only sees external-facing screens — no internal library, admin tools, or AI draft cards. When raising a **New comment**, the comment is bound to one exact document revision — here, `NG-SUB-02-EL-SLD-001 Rev A` — ensuring full traceability across revisions. Once submitted, it enters the controlled state machine at **New**."

---

### Scene 3 — Project Manager Triages & Bulk-Assigns (`pm@demo.test`)
- **Screen**: `/login` → `/comments?project=<NG-SUB-02>&assignee=none&status=ACTIVE`
- **On-Screen Actions**:
  1. Sign back in as **Project manager**.
  2. Navigate to **Comments** (`/comments`), filter by project **NG-SUB-02**, and click the **Unassigned** chip.
  3. Tick the newly created customer comment in the table.
  4. In the **Assign ticked comments to** bar, select **Demo Engineer**, set a due date, and click **Assign**.
  5. Observe the confirmation (`1 assigned.`) and sign out.
- **Narration**:
  > "Back as the **Project Manager**, we open **Comments**, filter to project `NG-SUB-02` and **Unassigned**, tick the newly raised customer comment, and bulk-assign it to **Demo Engineer** with a target due date. The engineer is automatically notified."

---

### Scene 4 — Engineer Reviews, Uses AI Assistant & Requests Clarification (`engineer@demo.test`)
- **Screen**: `/login` → `/` → `/comments/<newId>`
- **On-Screen Actions**:
  1. Click **Engineer** (`Demo Engineer`).
  2. On **My Work**, observe the assigned comment in the queue and click into it.
  3. Click **Start review** → status moves to **In review**.
  4. Under **Assistant**, click **Suggest classification**. Wait for the classification card (showing calibrated confidence %, reasoning, category, severity, and priority), then click **Accept** → status moves to **Classified**.
  5. Under **Assistant**, click **Find similar cases** to inspect earlier approved cases from `NG-SUB-00` and approved project specs.
  6. Click **Draft a response**. Open **Sources used** to verify the grounded passages (`NG-SUB-02-EL-SPE-010`) and earlier case citations.
  7. Edit the response textarea cleanly for the customer (removing citation markers such as `[D1]` / `[K1]`), select Disposition **Accepted**, and click **Save modified version** → status moves to **Response drafted** (tagged `AI-assisted`).
  8. Expand **Ask for clarification**, enter: *"Please confirm whether the 40 kA short-time withstand rating applies to both Bus Section A and Bus Section B."* and click **Send question** → status moves to **Clarification pending**.
  9. Click **Sign out**.
- **Narration**:
  > "Now signing in as **Demo Engineer**. We open the assigned comment from **My Work** and click **Start review**. Under **Assistant**, we request **Suggest classification** — two classifiers evaluate the text and report calibrated confidence based on historical test accuracy. We accept the classification."
  > "Next, we click **Find similar cases** and **Draft a response**. The assistant grounds its draft in approved specifications first and reviewed historical cases second, displaying every source passage used. Because the customer reads the final text, the engineer removes internal citation tags, refines the wording, selects **Accepted**, and saves the modified response. Finally, the engineer sends a **Clarification** question back to the customer."

---

### Scene 5 — Second Engineer Signs In & Checks Assigned Queue (`engineer2@demo.test`)
- **Screen**: `/login` → `/` → `/comments/<assigned-to-engineer2>`
- **On-Screen Actions**:
  1. On `/login`, fill in the standard email/password form with `engineer2@demo.test` and the demo password, then click **Sign in**.
  2. Show **Second Engineer**'s personalized **My Work** queue (overdue items and active work assigned specifically to `engineer2`).
  3. Open an active comment assigned to **Second Engineer** (e.g., an `Action pending` or `Response drafted` item on `NG-SUB-02`) to show isolated per-engineer responsibility, then click **Sign out**.
- **Narration**:
  > "Before the customer replies, let's also sign in via email and password as **Second Engineer** (`engineer2@demo.test`). Each engineer has an independent **My Work** queue focused strictly on their own assigned and overdue comments, keeping multi-engineer teams coordinated without stepping on each other's work."

---

### Scene 6 — Customer Answers the Clarification (`customer@demo.test`)
- **Screen**: `/login` → `/` → `/comments/<newId>`
- **On-Screen Actions**:
  1. Click **Customer**.
  2. On **My Work**, click the comment showing the open clarification.
  3. Note that the Customer sees the original comment and the open clarification question, while internal draft responses and AI cards remain hidden until approved.
  4. In **Answer**, type: *"Confirmed: 40 kA for 1 second applies to both Bus Section A and Bus Section B per project specification."* and click **Send answer**.
  5. Click **Sign out**.
- **Narration**:
  > "Returning as the **Customer**, the open clarification appears right on **My Work**. Notice the customer sees only the question — never unapproved internal drafts or AI suggestions. The customer submits the answer and signs out."

---

### Scene 7 — Engineer Resolves Clarification, Skips Optional Stages, Uploads Evidence & Submits (`engineer@demo.test`)
- **Screen**: `/login` → `/comments/<newId>`
- **On-Screen Actions**:
  1. Click **Engineer** and open the comment.
  2. Under **Work → Clarifications**, click **Mark resolved**.
  3. Under **Next step**, expand **Go to evidence**, enter the mandatory skip reason: *"Customer confirmed standard specification requirement; no separate decision or follow-up action needed."* and click **Go to evidence**.
  4. Point out the single-line lifecycle diagram: **Decision** and **Action** are permanently marked **skipped**.
  5. Expand **Upload evidence**, attach `demo-fault-calculation.pdf`, enter Type **Fault level calculation**, and click **Upload**.
  6. Click **Submit for approval** → status moves to **Approval pending**.
  7. Show the four-eyes guard message: *"You wrote this response, so someone else must approve it."*
  8. Click **Sign out**.
- **Narration**:
  > "Back as **Demo Engineer**, we mark the clarification resolved and jump forward to **Evidence** — the platform requires a written reason whenever optional stages like Decision or Action are skipped, and renders those skipped stages visibly on the single-line lifecycle diagram."
  > "After uploading the PDF fault calculation as evidence, we click **Submit for approval**. Notice the built-in four-eyes control: because Demo Engineer authored the response, the system blocks self-approval."

---

### Scene 8 — Reviewer Approves, Publishes CRS, Closes Comment & Approves Knowledge (`reviewer@demo.test`)
- **Screen**: `/login` → `/` → `/comments/<newId>` → `/crs` → `/crs/<crsId>` → `/comments/<newId>` → `/knowledge`
- **On-Screen Actions**:
  1. Click **Reviewer** (`Demo Reviewer`).
  2. On **My Work**, open the comment waiting for approval.
  3. Click **Approve response** (remarks: *"Verified against NG-SUB-02-EL-SPE-010 Clause 4.1."*) → status moves to **CRS pending**.
  4. Expand **Close this comment** to show the 8 closure checks: 7 pass, while *"An approved or published CRS contains this response"* is still missing (no Close button yet).
  5. Navigate to **Resolution sheets** (`/crs`), choose **NG-SUB-02-EL-SLD-001 Rev A**, and click **Generate new version**.
  6. On the CRS page (`/crs/<crsId>`), step through **Send for review** → **Approve sheet** → **Publish sheet** (now locked in the database).
  7. Click **Open comment** to return to `/comments/<newId>`. All 8 closure checks are now satisfied!
  8. Enter Governing document or specification **NG-SUB-02-EL-SPE-010 Clause 4.1**, Closure reason **Busbar 40 kA rating confirmed with customer and backed by fault calculation.**, and click **Close comment** → status moves to **Closed**.
  9. Open **Library** (`/knowledge`), filter **Draft**, show that newly closed comments start as **Draft** (ignored by the AI until reviewed), and click **Mark reviewed** on a draft case.
  10. Click **Sign out**.
- **Narration**:
  > "Now let's sign in as the **Reviewer**. Opening the comment from **My Work**, the Reviewer approves the response. Moving to **CRS pending**, the closure panel enforces eight explicit checks — and blocks closure until an approved or published Comment Resolution Sheet includes this response."
  > "Under **Resolution sheets**, we generate a new CRS for `NG-SUB-02-EL-SLD-001 Rev A`, send it for review, approve it, and publish it — locking the snapshot in PostgreSQL. Returning to the comment, all eight checks are green, and the Reviewer closes the comment."
  > "Finally, in the **Library**, every closed comment enters as a **Draft** and is excluded from AI retrieval until a Reviewer marks it **Reviewed** or **Approved for reuse**."

---

### Scene 9 — Customer Views Approved Response & Published Sheet (`customer@demo.test`)
- **Screen**: `/login` → `/crs/<crsId>` → `/comments/<newId>`
- **On-Screen Actions**:
  1. Click **Customer**.
  2. Open **Projects** → **NG-SUB-02** → **Resolution sheets** tab and open the published CRS sheet.
  3. Show that the Customer now sees the approved response, disposition, clarification Q&A, and closure reference, while internal decisions, actions, and evidence remain internal.
  4. Click **Sign out**.
- **Narration**:
  > "Once published, the **Customer** can open the locked Comment Resolution Sheet directly from the project workspace to view the approved resolution and clarification record, while internal engineering notes and evidence remain protected."

---

### Scene 10 — Auditor Inspects the Append-Only Audit Trail (`auditor@demo.test`)
- **Screen**: `/login` → `/` → `/audit`
- **On-Screen Actions**:
  1. Click **Auditor** (`Demo Auditor`).
  2. Show the read-only **Overview** (`/`) dashboard.
  3. Open **Audit log** (`/audit`) and scroll through the latest UTC events: creation, assignment, classification, AI suggestions & acceptance, clarification Q&A, evidence upload, approval, CRS lifecycle, and closure.
  4. Click **Sign out**.
- **Narration**:
  > "Next is the **Auditor**. With read-only access across projects, the Auditor inspects the append-only **Audit trail** in UTC — recording every state change, AI decision, file download, CRS publication, and closure with before-and-after payloads that no user can alter."

---

### Scene 11 — Administrator Manages Access, Closure Rules & Retention (`admin@demo.test`)
- **Screen**: `/login` → `/admin` → `/records`
- **On-Screen Actions**:
  1. Click **Administrator** (`Demo Administrator`).
  2. Open **Users and roles** (`/admin`), showing the user table, role management, project access (`May approve`, `May close`), and per-customer / per-project **Closure conditions**.
  3. Open **Records** (`/records`), showing **Retention periods**, **Legal holds**, and the **Audit archive** (chained SHA-256 verification).
  4. Click **Sign out**.
- **Narration**:
  > "Signing in as the **Administrator**, we open **Users and roles** to manage accounts, project memberships, and customer- or project-level closure conditions. Under **Records**, only the Administrator can define retention periods and place legal holds — while any actual data removal requires a second person to approve."

---

### Scene 12 — Platform Administrator Monitors System & Dual Control (`platform@demo.test`)
- **Screen**: `/login` → `/system` → `/records`
- **On-Screen Actions**:
  1. Click **Platform administrator**.
  2. Note the automatic redirect to **System status** (`/system`) — no **My Work**, **Comments**, **Projects**, or **Library** access.
  3. Scroll through **Alerts**, **Now** (DB latency, sessions, backups, audit archive, background jobs, local embedding model, classifier version, LLM status), **What administrators may do with engineering records** (toggles controlled exclusively by Platform Admin), and **AI quality, last measurement**.
  4. Open **Records** (`/records`) to show Platform Admin can decide proposed removals (dual control) without being able to change retention periods or holds.
  5. Click **Sign out**.
- **Narration**:
  > "Now as **Platform Administrator** — notice there is zero access to engineering projects or comments. They land on **System status** to monitor database health, backups, background jobs, local AI models, and evaluation benchmarks, and uniquely control what Administrators are allowed to do with engineering records. On **Records**, they act as the second approver for retention disposals, enforcing strict separation of duties."

---

### Scene 13 — Other Customer's Engineer Verifies Multi-Tenant Isolation (`outsider@demo.test`)
- **Screen**: `/login` → `/` → `/projects` → `/login`
- **On-Screen Actions**:
  1. Click **Engineer, other customer** (`Helio Engineer`).
  2. On **My Work** (`/`) and **Projects** (`/projects`), verify only **HD-DC-07 (Data Center Power Train)** for **Helio Data Centers** appears. Zero Northgrid projects (`NG-SUB-01`, `NG-SUB-02`, `NG-SUB-00`), comments, or knowledge cases are visible.
  3. Click **Sign out** to return cleanly to the Sign-in page.
- **Narration**:
  > "Finally, we sign in as **Engineer, other customer** (`Helio Engineer`). They see only **HD-DC-07** for **Helio Data Centers**. Every Northgrid project, comment, and library entry is completely invisible — enforced not just in application code, but directly at the PostgreSQL Row-Level Security layer."
  > "That completes the end-to-end demonstration across every user role in the Engineering Comment Platform."
