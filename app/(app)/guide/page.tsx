import { LifecycleLine, Section } from '@/components/ui';
import { requireUser } from '@/lib/session.ts';
import type { Role } from '@/lib/permissions.ts';

const STEPS: Record<Role, string[]> = {
  ENGINEER: ['Open a comment from Home and start the review.', 'Classify it. The assistant can suggest a category; you decide.', 'Write the response, or ask for a draft. Every draft shows its sources. Accept it, change it or reject it.', 'Ask the customer a question, record actions and upload evidence when the comment needs them. Stages it does not need can be skipped with a reason.', 'Submit for approval. Someone other than the author approves.', 'When something is stuck, open Manage on the comment and escalate it to the project manager.'],
  REVIEWER: ['Home lists the responses and decisions waiting for you.', 'Approve a response, or return it and say what must change. One evidence item can be rejected on its own.', 'Generate the resolution sheet for the document revision, review it and publish it. A published version cannot change.', 'Close the comment. All eight closure checks must be met.', 'When something is stuck, open Manage on the comment and escalate it to the project manager.', 'Under Knowledge, approve closed cases that are good enough to reuse. Until then the assistant never uses them.'],
  PROJECT_MANAGER: ['Home lists comments without an owner, everything overdue, and what was escalated to you. Say how you handled an escalation; it is kept with the comment.', 'Under Comments, choose a project, tick comments and assign them together.', 'Import comments from Excel, from the notes in a PDF or from a scan. Check the preview before anything is saved.', 'Register new document revisions, or see on the project page what was read from the EDMS and what was left out. Comments stay on the revision they were made on until you carry them forward.', 'Open the project report for the figures, or close the project when every comment is finished.', 'On the project page you can set the security class of a document, limit who sees it, and give the project its own rules for severity and priority.'],
  CUSTOMER: ['Create a comment on the exact revision you reviewed. Saying what would resolve it saves a round of questions.', 'Answer questions from the engineers. They are listed on Home.', 'Review approved responses and say whether you accept them.', 'Read published resolution sheets.'],
  AUDITOR: ['Every record in your projects is readable, and nothing can be changed.', 'The audit trail shows who did what and when, including downloads and exports. Nobody can edit it. A large export is made in the background and waits for you under My exports for a week.', 'Open any comment to follow it from the document revision to closure.'],
  ADMIN: ['Add customers and people, and give people access to projects.', 'The right to approve or close is granted per project.', 'Closure conditions can be set per customer or project. Each change needs a reason.', 'Under Records you set how long data is kept and place legal holds. Nothing is removed until a second person approves it.', 'You cannot change your own access; another administrator does that.'],
  PLATFORM_ADMIN: ['System status shows alerts, the health of the platform, background jobs and the last AI measurement.', 'There you also set what administrators may do with engineering records.', 'Under Records you approve or refuse removals that a retention period proposes, and see whether the audit archive agrees with the database.', 'You have no access to engineering records.'],
};

export default async function Guide() {
  const u = await requireUser();
  return (
    <>
      <div className="title"><h1>Guide</h1></div>
      <div style={{ maxWidth: 820 }}>
        <Section title="What you do"><ol className="guide">{STEPS[u.role].map((s) => <li key={s}>{s}</li>)}</ol></Section>
        {u.role !== 'PLATFORM_ADMIN' && <Section title="How a comment moves"><p>The line shows where a comment is. Green is done, squares are approval gates, dashed marks were skipped.</p><LifecycleLine status="EVIDENCE_PENDING" history={['NEW', 'IN_REVIEW', 'CLASSIFIED', 'RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'EVIDENCE_PENDING'].map((to_status) => ({ to_status }))} /></Section>}
        {u.role !== 'CUSTOMER' && u.role !== 'PLATFORM_ADMIN' && <Section title="What the assistant may do"><p>It suggests and never decides. It quotes approved project documents first and approved earlier cases of the same customer second. It says when it has too little evidence, and it points out values that are in none of its sources. When no language model is available it still works, with simpler drafts.</p></Section>}
      </div>
    </>
  );
}
