// Flagship video storyboard, chapter cards, and narration cues.
// Every single "Already Built" capability is proven live on a zero-seed installation
// with tight screen-to-voice alignment, zero hype copy, and honest offline-AI disclosure.
//
// Pronunciations in `narration` are tuned for ElevenLabs (voice George, eleven_v4).
// Captions (`captionText`) keep normal spelling for crisp Netflix-style subtitles.

export const CHAPTER_CARDS = {
  intro: {
    id: 'intro',
    kicker: 'SCHNEIDER ELECTRIC · PROTOTYPE WALKTHROUGH',
    title: 'AI-Assisted Engineering Comment Resolution & Knowledge Platform',
    subtitle: 'Full live proof of every capability already built — running on a completely blank installation with zero pre-seeded data.',
    durationMs: 11500,
    pillars: [
      ['01', 'Document Revision Tracking & Lineage'],
      ['02', 'Duplicate & Related-Comment Detection'],
      ['03', 'Grounded AI Response Preparation'],
      ['04', 'Workflow, Four-Eyes Approval & Closure'],
      ['05', 'Security, RLS & SHA-256 Audit Archive'],
    ],
  },
  ch1: {
    id: 'ch1',
    num: '01',
    title: 'Clean Install & Role Setup',
    subtitle: 'Zero sample data · Production sign-in · Two isolated customers · Named RBAC accounts',
    durationMs: 3200,
  },
  ch2: {
    id: 'ch2',
    num: '02',
    title: 'Document Revision Tracking & Lineage',
    subtitle: 'Current / Superseded lifecycle · Superseded alerts · Carry-forward history · Rev A vs Rev B comparison',
    durationMs: 3200,
  },
  ch3: {
    id: 'ch3',
    num: '03',
    title: 'Duplicate Identification',
    subtitle: 'External ID · Exact same-rev · Paraphrased cross-rev · Confirmation gate · Mark Duplicate · Related AI',
    durationMs: 3200,
  },
  ch4: {
    id: 'ch4',
    num: '04',
    title: 'AI-Assisted Response Preparation',
    subtitle: 'Project spec prioritized over earlier cases · Citations · Numeric conflict · Accept / Modify / Reject · Offline mode',
    durationMs: 3200,
  },
  ch5: {
    id: 'ch5',
    num: '05',
    title: 'Engineering Workflow & Approval',
    subtitle: 'Clarification · Decision · Action · Evidence v1→v2 · Four-eyes · Return for rework · 8 closure checks · Reopen',
    durationMs: 3200,
  },
  ch6: {
    id: 'ch6',
    num: '06',
    title: 'Security & Audit Controls',
    subtitle: 'File screening · Restricted-doc AI block · PostgreSQL RLS · RBAC · Append-only audit · Chained SHA-256 archive',
    durationMs: 3200,
  },
  outro: {
    id: 'outro',
    kicker: 'WALKTHROUGH COMPLETE',
    title: 'Five Built Pillars Verified Live',
    subtitle: 'All workflows ran end-to-end on a clean PostgreSQL 17 database with zero sample data.',
    durationMs: 11000,
    built: [
      'Revision lifecycle, carry-forward & Rev A vs Rev B comparison',
      'External ID, exact, paraphrased duplicates & related-comment AI',
      'Grounded drafts, citations, 25 kA vs 40 kA conflict & decision log',
      'Full workflow, four-eyes guard, rework, 8 checks & reopen',
      'RLS isolation, restricted-doc block, screening & SHA-256 archive',
    ],
    nextTitle: 'Next Milestone (Awaiting Customer Inputs & Approval)',
    nextItems: [
      'Live LLM provider approval (gateway wired for Bedrock, Groq, Anthropic)',
      'Actual customer CRS Excel template round-trip mapping',
      'Contractual requirement traceability against Tender / BID documents',
    ],
  },
};

export const FLAGSHIP_CUES = [
  // ---- INTRO ----
  {
    id: '00-intro',
    chapter: 'intro',
    badge: 'OVERVIEW',
    callout: 'Zero-seed installation · 5 built pillars',
    narration: 'This walkthrough proves every capability already built in the Engineering Comment Resolution Platform, running live on a blank database with zero preloaded data. We will cover revision tracking, duplicate detection, offline AI drafting, full workflow approvals, and security controls.',
    captionText: 'This walkthrough proves every capability already built in the Engineering Comment Resolution Platform, running live on a blank database with zero preloaded data. We will cover revision tracking, duplicate detection, offline AI drafting, full workflow approvals, and security controls.',
  },

  // ---- CHAPTER 1: CLEAN INSTALL & ROLE SETUP ----
  {
    id: '01-clean-login',
    chapter: 'ch1',
    badge: '01 · CLEAN INSTALL',
    callout: 'Production sign-in · No demo buttons',
    narration: 'Here is a fresh production sign-in screen—no demo buttons and no sample projects. Only the initial administrator exists until accounts and projects are created live.',
    captionText: 'Here is a fresh production sign-in screen — no demo buttons and no sample projects. Only the initial administrator exists until accounts and projects are created live.',
  },
  {
    id: '02-admin-setup',
    chapter: 'ch1',
    badge: '01 · ROLE SETUP',
    callout: 'Two customers · Named role accounts · 3 projects',
    narration: 'The administrator creates two separate customers—Northgrid Utilities and Helio Data Centers—plus named accounts for Project Manager, Engineer, Reviewer, Customer, Auditor, and a Helio engineer. The Project Manager then creates three projects: an earlier tender, SUB-00, the active substation project, SUB-01, and Helio’s DC-01.',
    captionText: 'The administrator creates two separate customers — Northgrid Utilities and Helio Data Centers — plus named accounts for Project Manager, Engineer, Reviewer, Customer, Auditor, and a Helio engineer. The Project Manager then creates three projects: SUB-00, SUB-01, and Helio DC-01.',
  },

  // ---- CHAPTER 2: DOCUMENT REVISION TRACKING & LINEAGE ----
  {
    id: '03-rev-lifecycle',
    chapter: 'ch2',
    badge: '02 · REVISIONS',
    callout: 'Rev A approved spec & customer comments',
    narration: 'On SUB-01, the Project Manager registers the Single Line Diagram at Revision A and uploads the approved switchgear specification PDF stating a forty kiloamp short-time rating. The Customer then raises two Revision A comments: a busbar fault-level comment with external ID EXT-BUS-01, and an anchor-bolt comment.',
    captionText: 'On SUB-01, the Project Manager registers the Single Line Diagram at Revision A and uploads the approved switchgear specification PDF stating a 40 kA short-time rating. The Customer then raises two Revision A comments: EXT-BUS-01 (busbar fault level) and an anchor-bolt comment.',
  },
  {
    id: '04-superseded-carry',
    chapter: 'ch2',
    badge: '02 · LINEAGE',
    callout: 'Rev B supersedes Rev A · Carry forward',
    narration: 'When Revision B is registered, Revision A switches to Superseded automatically. The project overview immediately flags open comments left on the superseded revision. Opening the busbar comment, the Project Manager carries it forward to Revision B—creating a linked copy while preserving full history on Revision A.',
    captionText: 'When Revision B is registered, Revision A switches to Superseded automatically. The project overview flags open comments left on the superseded revision. Carrying the busbar comment forward to Revision B creates a linked copy while preserving full history on Revision A.',
  },
  {
    id: '05-rev-compare',
    chapter: 'ch2',
    badge: '02 · COMPARE VIEW',
    callout: 'Rev A vs Rev B · Lineage & status deltas',
    narration: 'Inside Compare Revisions, engineers inspect Revision A beside Revision B across every category: All, New, Repeated, Unresolved, Closed, and Superseded. Carried-forward links, matching criteria, and status changes stay visible in one place.',
    captionText: 'Inside Compare Revisions, engineers inspect Revision A beside Revision B across every category: All, New, Repeated, Unresolved, Closed, and Superseded. Carried-forward links, matching criteria, and status changes stay visible in one place.',
  },

  // ---- CHAPTER 3: DUPLICATE IDENTIFICATION ----
  {
    id: '06-dup-external-id',
    chapter: 'ch3',
    badge: '03 · EXTERNAL ID',
    callout: 'Project-wide external ID match warning',
    narration: 'First, submitting a new comment with the existing external ID EXT-BUS-01 raises a warning across the entire project—showing the matching reference, revision, status, and why it matched. Nothing is created until an engineer confirms the checkbox.',
    captionText: 'First, submitting a new comment with existing external ID EXT-BUS-01 raises a project-wide warning — showing the matching reference, revision, status, and match reason. Nothing is created until an engineer confirms the checkbox.',
  },
  {
    id: '07-dup-exact-same',
    chapter: 'ch3',
    badge: '03 · EXACT MATCH',
    callout: 'Same-revision duplicate blocked until confirmed',
    narration: 'Repeating the same wording on Revision A triggers a strict same-revision duplicate check. Again, the existing comment is never silently merged or deleted.',
    captionText: 'Repeating the same wording on Revision A triggers a strict same-revision duplicate check. Again, the existing comment is never silently merged or deleted.',
  },
  {
    id: '08-dup-paraphrase',
    chapter: 'ch3',
    badge: '03 · CROSS-REV SEMANTIC',
    callout: 'Paraphrased Rev B matches Rev A · Confirm',
    narration: 'Now the anchor-bolt comment is reworded completely differently on Revision B. Semantic similarity catches it across revisions and displays the score. Here the engineer confirms creating it as a separate record, then links it explicitly using Mark as Duplicate—preserving both records and their full audit history.',
    captionText: 'Now the anchor-bolt comment is reworded differently on Revision B. Semantic similarity catches it across revisions with the score shown. The engineer confirms creating a separate record, then marks it as a duplicate — preserving both records and their audit history.',
  },
  {
    id: '09-related-ai',
    chapter: 'ch3',
    badge: '03 · RELATED AI',
    callout: 'On-demand semantic related-comment links',
    narration: 'Finally, on-demand Related Comments retrieval finds technically similar comments across revisions with cosine similarity scores. An engineer reviews each candidate, ticks the relevant link, and confirms it manually.',
    captionText: 'On-demand Related Comments retrieval finds technically similar comments across revisions with similarity scores. An engineer reviews each candidate, ticks the relevant link, and confirms it manually.',
  },

  // ---- CHAPTER 4: AI-ASSISTED RESPONSE PREPARATION ----
  {
    id: '10-ai-context-note',
    chapter: 'ch4',
    badge: '04 · PRIOR CASE',
    callout: 'SUB-00 approved case: 25 kA vs spec 40 kA',
    narration: 'To test grounded retrieval honestly, we have already closed an earlier Northgrid case on SUB-00 stating twenty-five kiloamps and approved it in the Library. The current approved SUB-01 specification states forty kiloamps. The live LLM gateway is wired for Amazon Bedrock, Groq, and Anthropic, and is currently running in offline mode until a provider is approved.',
    captionText: 'An earlier approved Northgrid case on SUB-00 states 25 kA, while the current SUB-01 specification states 40 kA. The live LLM gateway is wired for Amazon Bedrock, Groq, and Anthropic, running in offline mode until a provider is approved.',
  },
  {
    id: '11-ai-accept-classify',
    chapter: 'ch4',
    badge: '04 · ACCEPT',
    callout: 'Suggest classification → Accept logged',
    narration: 'On the Revision B busbar comment, the engineer starts review and runs Suggest Classification. Offline mode reports measured confidence without altering the comment. Clicking Accept applies the category and logs the decision with user and timestamp.',
    captionText: 'On the Revision B busbar comment, the engineer starts review and runs Suggest Classification. Offline mode reports measured confidence without altering the comment. Clicking Accept applies the category and logs the decision.',
  },
  {
    id: '12-ai-draft-conflict',
    chapter: 'ch4',
    badge: '04 · CONFLICT & MODIFY',
    callout: 'Spec [D] beats case [K] · 25 kA vs 40 kA alert',
    narration: 'Next, Draft a Response retrieves the approved project specification ahead of the earlier case, cites document, revision, and page tags, and raises a live numeric conflict warning: the earlier case says twenty-five kiloamps while the current spec says forty kiloamps. The ungrounded-value guard also checks live model output for unsupported numbers. Editing the draft and saving logs it as Modified.',
    captionText: 'Draft a Response ranks the approved project spec ahead of the earlier case, cites document, revision, and page, and flags a numeric conflict: 25 kA in the earlier case vs 40 kA in the current spec. Editing and saving logs the decision as Modified.',
  },
  {
    id: '13-ai-reject',
    chapter: 'ch4',
    badge: '04 · REJECT',
    callout: 'Find similar cases → Reject with reason code',
    narration: 'Running Find Similar Cases lets the engineer reject a recommendation with a structured reason code and explanation—completing all three logged decisions: Accept, Modify, and Reject.',
    captionText: 'Running Find Similar Cases lets the engineer reject a recommendation with a structured reason code and explanation — completing Accept, Modify, and Reject decision logging.',
  },

  // ---- CHAPTER 5: ENGINEERING WORKFLOW & APPROVAL ----
  {
    id: '14-clarification',
    chapter: 'ch5',
    badge: '05 · CLARIFICATION',
    callout: 'Ask → Customer answers (drafts hidden) → Resolve',
    narration: 'Moving through the complete workflow with no skipped stages, the engineer asks a clarification question. Signing in as the Customer, internal AI cards and unapproved drafts stay completely hidden while the Customer answers. The engineer then marks the clarification resolved.',
    captionText: 'Moving through every stage, the engineer asks a clarification question. As the Customer, internal AI cards and unapproved drafts stay completely hidden while answering. The engineer then resolves the clarification.',
  },
  {
    id: '15-decision-action',
    chapter: 'ch5',
    badge: '05 · DECISION & ACTION',
    callout: 'Independent approval & mandatory action',
    narration: 'At Decision Pending, the engineer records the technical decision and an independent Reviewer approves it. Next, a mandatory follow-up action is assigned and marked complete with verification notes.',
    captionText: 'At Decision Pending, the engineer records the technical decision and an independent Reviewer approves it. A mandatory follow-up action is then assigned and marked complete with verification notes.',
  },
  {
    id: '16-evidence-versioning',
    chapter: 'ch5',
    badge: '05 · EVIDENCE',
    callout: 'v1 rejected with reason → v2 replaces E1',
    narration: 'In Evidence, the engineer uploads preliminary calculation v1. The Reviewer rejects it with a written reason, so the engineer uploads verified calculation v2, replacing E1 and preserving the rejected version in the history.',
    captionText: 'In Evidence, the engineer uploads draft calculation v1. The Reviewer rejects it with a written reason, so the engineer uploads verified v2, replacing E1 while preserving v1 in the history.',
  },
  {
    id: '17-foureyes-rework',
    chapter: 'ch5',
    badge: '05 · 4-EYES & REWORK',
    callout: 'Self-approval blocked · Return for rework',
    narration: 'Here, on a Reviewer-authored response, the four-eyes rule blocks self-approval directly on screen. Returning to the busbar comment, the Reviewer uses Return for Rework with a required reason, sending the comment back to draft. After saving an updated response and resubmitting, the Reviewer approves it independently.',
    captionText: 'On a Reviewer-authored response, the four-eyes rule blocks self-approval on screen. Back on the busbar comment, the Reviewer uses Return for Rework, sends it back to draft, and independently approves the resubmitted version.',
  },
  {
    id: '18-crs-closure',
    chapter: 'ch5',
    badge: '05 · 8 CLOSURE CHECKS',
    callout: 'Blocked → Publish DB-locked CRS → All 8 green',
    narration: 'Before closing, the server enforces eight mandatory checks—blocking closure until a published resolution sheet covers this revision. The team generates, reviews, approves, and publishes a PostgreSQL-locked CRS version and exports Excel. Back on the comment, all eight checks turn green and the comment closes cleanly.',
    captionText: 'Eight mandatory closure checks are enforced server-side — blocking closure until a published sheet covers this revision. After generating, approving, and publishing a locked CRS with Excel export, all eight checks turn green and the comment closes.',
  },
  {
    id: '19-reopen-retire',
    chapter: 'ch5',
    badge: '05 · REOPEN',
    callout: 'Reopening auto-retires Library entry',
    narration: 'In the Library, the newly closed comment appears as Draft—excluded from AI reuse until approved. When the Reviewer reopens that closed comment, it returns to active review and automatically retires its Library entry so superseded guidance is never reused.',
    captionText: 'In the Library, the closed comment starts as Draft. When the Reviewer reopens that comment, it returns to active review and automatically retires its Library entry so superseded guidance is never reused.',
  },

  // ---- CHAPTER 6: SECURITY & AUDIT CONTROLS ----
  {
    id: '20-file-screening',
    chapter: 'ch6',
    badge: '06 · FILE SCREENING',
    callout: 'Spoofed PDF & 17.8 MB file refused cleanly',
    narration: 'Now for security controls. First, file screening rejects a text file disguised as a PDF because its content does not match its extension. Next, the real seventeen point eight megabyte commented PDF is refused at the ten megabyte import limit, while valid uploads store a verified SHA-256 fingerprint.',
    captionText: 'File screening rejects a text file disguised as a PDF because its content does not match its extension. Next, the 17.8 MB commented PDF is refused at the 10 MB import limit, while valid uploads store a SHA-256 fingerprint.',
  },
  {
    id: '21-restricted-doc',
    chapter: 'ch6',
    badge: '06 · RESTRICTED AI',
    callout: 'Nothing sent to an external language model',
    narration: 'Marking the Single Line Diagram as Restricted and running Draft a Response displays the platform safeguard verbatim: this document is restricted, so nothing was sent to a language model.',
    captionText: 'Marking the Single Line Diagram as Restricted and running Draft a Response displays the safeguard verbatim: "This document is restricted, so nothing was sent to a language model."',
  },
  {
    id: '22-rls-rbac',
    chapter: 'ch6',
    badge: '06 · RLS & RBAC',
    callout: 'Helio engineer sees zero Northgrid records',
    narration: 'Across roles, the Customer sees only published sheets and their own comments, while the Platform Administrator sees System Status without access to any engineering record. Signing in as the Helio Data Centers engineer confirms PostgreSQL row-level security: zero Northgrid projects, documents, or comments appear.',
    captionText: 'The Customer sees only published sheets and their own comments, and the Platform Admin sees System Status only. The Helio engineer confirms PostgreSQL row-level security: zero Northgrid data appears.',
  },
  {
    id: '23-audit-chain',
    chapter: 'ch6',
    badge: '06 · SHA-256 ARCHIVE',
    callout: 'Append-only UTC audit + chained archive files',
    narration: 'Finally, the Auditor reviews the append-only UTC audit trail with CSV export. Under Records and Retention, real archived audit files chain each SHA-256 digest to the previous file—and every checked file agrees with the database.',
    captionText: 'The Auditor reviews the append-only UTC audit trail with CSV export. Under Records and Retention, archived audit files chain each SHA-256 digest to the previous file, verified against the database.',
  },

  // ---- OUTRO ----
  {
    id: '24-outro',
    chapter: 'outro',
    badge: 'SUMMARY',
    callout: 'All 5 built pillars verified live',
    narration: 'Every capability in our update has now been verified live on a clean installation. With customer inputs and provider approval, we are ready for the next phase: live LLM validation, customer CRS template round-trip, and contractual requirement traceability. Thank you for watching.',
    captionText: 'Every capability in our update has been verified live on a clean installation. Next: live LLM validation, customer CRS template round-trip, and contractual requirement traceability. Thank you for watching.',
  },
];
