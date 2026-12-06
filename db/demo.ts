// npm run db:demo   Adds a lively demo project on top of the basic data. Everything is invented. Adds only, never changes
// or deletes existing records, and does nothing if it was run before. Comments go through the real workflow.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

process.env.GROQ_API_KEY = process.env.ANTHROPIC_API_KEY = ''; // no paid calls while filling the database
const { one, pool, q } = await import('../lib/db.ts');
const C = await import('../lib/comments.ts');
const A = await import('../lib/ai.ts');
const R = await import('../lib/references.ts');
const { crsAct, generateCrs } = await import('../lib/crs.ts');
const { runNextJob } = await import('../lib/jobs.ts');
const P = await import('../lib/projects.ts');
const { normalize } = await import('../lib/text.ts');
const { putFile } = await import('../lib/storage.ts');
const { makePdf } = await import('./make-pdf.ts');
const { reindex } = await import('./setup.ts');
type Ctx = import('../lib/auth.ts').Ctx;
type Golden = Record<string, { problem: string; resolution: string; governing_ref: string; similar_1: string; similar_2: string }[]>;

const dbo = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL });
await dbo.connect();
if (await one(dbo, `select 1 from projects where code = 'NG-SUB-02'`)) { console.log('The demo project is already there. Nothing was changed.'); process.exit(0); }
const golden = JSON.parse(readFileSync(new URL('../data/golden.json', import.meta.url), 'utf8')) as Golden;
const as: Record<string, Ctx> = {};
for (const u of await q(dbo, 'select id, email, name, role, customer_id from users')) as[u.email.split('@')[0]] = { user: u as Ctx['user'], ip: 'demo' };
const { engineer, engineer2, reviewer, pm, customer, auditor, admin } = as;
const customerId = (await one(dbo, `select id from customers where name = 'Northgrid Utilities'`))!.id;
const oldProject = (await one(dbo, `select id from projects where code = 'NG-SUB-00'`))!.id;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

// ---- The project, its people and documents
const pid = Number((await P.createProject(pm, { code: 'NG-SUB-02', name: 'Harbor Substation Extension', customerId, description: 'New 33 kV switchroom, two transformers and a control building extension.' })).redirect.split('/').pop());
for (const who of [engineer, engineer2, auditor, customer]) await P.saveMember(admin, { projectId: pid, userId: who.user.id });
await P.saveMember(admin, { projectId: pid, userId: reviewer.user.id, canClose: true });
await dbo.query('insert into project_members (project_id, user_id) values ($1, $2)', [pid, admin.user.id]);
const DOCS: [string, string, string, string][] = [
  ['EL-SLD-001', 'Main Single Line Diagram', 'Drawing', 'Electrical'], ['EL-CAL-002', 'Cable Sizing Calculation', 'Calculation', 'Electrical'], ['IC-PHI-003', 'Control Philosophy', 'Report', 'Instrumentation & Control'],
  ['ME-DWG-004', 'HVAC Layout, Switchroom', 'Drawing', 'Mechanical'], ['CV-DWG-005', 'Transformer Foundations', 'Drawing', 'Structural'], ['SA-REP-006', 'Arc Flash Study', 'Report', 'Safety & Compliance'],
  ['GE-LST-007', 'Drawing Register', 'List', 'Documentation'], ['IF-REG-008', 'Interface Register', 'List', 'Interface'],
  ['EL-SPE-010', 'Switchgear and Cable Specification', 'Specification', 'Electrical'], ['IC-SPE-011', 'Control System Specification', 'Specification', 'Instrumentation & Control'],
];
for (const [number, title, docType, discipline] of DOCS) await P.createDocument(pm, pid, { number: `NG-SUB-02-${number}`, rev: 'A', title, docType, discipline, edmsUrl: `edms://NG-SUB-02-${number}`, effectiveDate: day(-60) });
const doc = async (n: string) => (await one(dbo, `select id from documents where number = $1`, [`NG-SUB-02-${n}`]))!.id as number;
const rev = async (n: string) => (await one(dbo, `select id from revisions where document_id = $1 and status = 'CURRENT'`, [await doc(n)]))!.id as number;

// ---- Approved specifications the assistant may quote
const keep = async (name: string, body: Buffer) => { const key = `demo-${Date.now()}-${Math.random().toString(36).slice(2)}`; await putFile(key, body); return { name, key, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }; };
const SPEC: Record<string, string[][]> = {
  'EL-SPE-010': [
    ['Switchgear and Cable Specification, invented for demonstration.', '4.1 The short time withstand rating of every 33 kV busbar shall be at least 40 kA for 1 second and', 'shall not be lower than the value in the approved fault level study.', '4.2 Circuit breaker interrupting capacity shall be stated on the single line diagram.', '4.3 A protection coordination study shall be submitted for every feeder before relay settings are issued.'],
    ['5.1 Cables shall be sized for full load current after derating for grouping and ambient temperature.', '5.2 Voltage drop at motor terminals shall not exceed 15 percent during starting.', '5.3 Earthing grid resistance shall not exceed 1 ohm. Conductors shall be copper of at least 240 square millimetres.', '6.1 Arc flash labels shall show incident energy, working distance and the required protective equipment.'],
  ],
  'IC-SPE-011': [
    ['Control System Specification, invented for demonstration.', '3.1 Input and output modules shall have at least 20 percent spare channels.', '3.2 Every alarm shall have a setpoint in the alarm list before factory testing.', '3.3 Communication with the substation control system shall use IEC 61850. Gateways to other protocols need approval.'],
    ['4.1 Trip interlocks shall be hard wired. Software interlocks may only add to them.', '4.2 The register map of every Modbus device shall be issued with the control philosophy.'],
  ],
};
for (const [n, pages] of Object.entries(SPEC)) {
  const r = await rev(n);
  await R.setApproval(pm, r, { approvalStatus: 'APPROVED' });
  await R.addReference(pm, r, await keep(`NG-SUB-02-${n}.pdf`, makePdf(pages.map((lines) => ({ lines })))));
}
while (await runNextJob());

// ---- Earlier cases from the finished project: the knowledge base
const CASE_DOC: Record<string, number> = {};
for (const discipline of Object.keys(golden)) {
  const number = `NG-SUB-00-REF-${String(Object.keys(CASE_DOC).length + 1).padStart(3, '0')}`;
  const d = (await one(dbo, `insert into documents (project_id, number, title, doc_type, discipline, created_by) values ($1,$2,$3,'Report',$4,$5) returning id`, [oldProject, number, `${discipline} design report`, discipline, pm.user.id]))!.id;
  CASE_DOC[discipline] = (await one(dbo, `insert into revisions (document_id, rev, approval_status, created_by) values ($1,'C','APPROVED',$2) returning id`, [d, pm.user.id]))!.id;
}
for (const [discipline, cases] of Object.entries(golden)) for (const [n, k] of cases.entries()) {
  const r = (await one(dbo, 'select document_id from revisions where id = $1', [CASE_DOC[discipline]]))!;
  const id = (await one(dbo, `insert into comments (customer_id, project_id, document_id, revision_id, source, discipline, raw_text, normalized_text, category, severity, priority, status, evidence_required, governing_ref, created_by, created_at)
    values ($1,$2,$3,$4,'MANUAL',$5,$6,$7,$5,'MAJOR','HIGH','CLOSED',false,$8,$9, now() - make_interval(days => $10)) returning id`,
    [customerId, oldProject, r.document_id, CASE_DOC[discipline], discipline, k.problem, normalize(k.problem), k.governing_ref, reviewer.user.id, 200 + n]))!.id;
  const response = (await one(dbo, `insert into responses (comment_id, version, body, state, disposition, created_by) values ($1,1,$2,'APPROVED','ACCEPTED',$3) returning id`, [id, k.resolution, engineer.user.id]))!.id;
  await dbo.query(`insert into status_history (comment_id, to_status, action, user_id, at) values ($1,'CLOSED','SEED',$2, now() - interval '180 days')`, [id, reviewer.user.id]);
  await dbo.query(`insert into approvals (comment_id, kind, outcome, response_id, user_id, at) values ($1,'TECHNICAL','APPROVED',$2,$3, now() - interval '185 days')`, [id, response, reviewer.user.id]);
  await dbo.query(`insert into closures (comment_id, reason, governing_ref, response_id, user_id, at) values ($1,'Resolved and verified.',$2,$3,$4, now() - interval '180 days')`, [id, k.governing_ref, response, reviewer.user.id]);
  // Not everything closed is trusted: some cases still wait for a reviewer (11.4).
  const state = n === 5 ? 'DRAFT' : n === 4 ? 'REVIEWED' : 'APPROVED';
  await dbo.query(`insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref, state, reviewed_by, reviewed_at) values ($1,$2,$3,$4,$5,$6,$7,$8::text,case when $8::text = 'DRAFT' then null else $9::int end, case when $8::text = 'DRAFT' then null else now() end)`,
    [id, oldProject, CASE_DOC[discipline], discipline, k.problem, k.resolution, k.governing_ref, state, reviewer.user.id]);
}
await reindex(dbo);

// ---- Current comments, taken through the workflow as far as each one goes
const MAIN: Record<string, string> = { Electrical: 'EL-SLD-001', 'Instrumentation & Control': 'IC-PHI-003', Mechanical: 'ME-DWG-004', Structural: 'CV-DWG-005', 'Safety & Compliance': 'SA-REP-006', Documentation: 'GE-LST-007', Interface: 'IF-REG-008' };
type Stage = 'NEW' | 'REVIEW' | 'CLASSIFIED' | 'RESPONSE' | 'RETURNED' | 'QUESTION' | 'ANSWERED' | 'DECISION' | 'ACTION' | 'EVIDENCE' | 'APPROVAL' | 'CRS' | 'CLOSED' | 'WITHDRAWN';
const PLAN: [string, number, Stage, { due?: number; owner?: 'engineer' | 'engineer2' | null; by?: string }][] = [
  ['Electrical', 0, 'APPROVAL', { due: 3, owner: 'engineer' }], ['Electrical', 1, 'CLOSED', { owner: 'engineer' }], ['Electrical', 2, 'CLOSED', { owner: 'engineer2' }], ['Electrical', 3, 'RETURNED', { due: 2, owner: 'engineer' }], ['Electrical', 4, 'NEW', { due: 6, owner: null, by: 'customer' }], ['Electrical', 5, 'CRS', { owner: 'engineer' }],
  ['Instrumentation & Control', 0, 'QUESTION', { due: 4, owner: 'engineer' }], ['Instrumentation & Control', 1, 'ANSWERED', { due: 5, owner: 'engineer' }], ['Instrumentation & Control', 2, 'ACTION', { due: -2, owner: 'engineer2' }], ['Instrumentation & Control', 3, 'APPROVAL', { due: 1, owner: 'engineer2' }], ['Instrumentation & Control', 4, 'NEW', { due: 9, owner: 'engineer', by: 'customer' }],
  ['Mechanical', 1, 'DECISION', { due: 7, owner: 'engineer2' }], ['Mechanical', 2, 'REVIEW', { due: 8, owner: 'engineer2' }], ['Mechanical', 4, 'CLOSED', { owner: 'engineer2' }],
  ['Structural', 0, 'EVIDENCE', { due: -4, owner: 'engineer' }], ['Structural', 1, 'CLASSIFIED', { due: 10, owner: 'engineer' }], ['Structural', 3, 'CLOSED', { owner: 'engineer' }],
  ['Safety & Compliance', 0, 'APPROVAL', { due: -1, owner: 'engineer' }], ['Safety & Compliance', 1, 'RESPONSE', { due: 5, owner: 'engineer2' }], ['Safety & Compliance', 3, 'CRS', { owner: 'engineer2' }], ['Safety & Compliance', 4, 'NEW', { due: 12, owner: null }],
  ['Documentation', 0, 'CLOSED', { owner: 'engineer2' }], ['Documentation', 1, 'WITHDRAWN', { owner: null }], ['Documentation', 2, 'REVIEW', { due: 15, owner: 'engineer2' }],
  ['Interface', 0, 'QUESTION', { due: -3, owner: 'engineer' }], ['Interface', 1, 'CLASSIFIED', { due: 11, owner: 'engineer2' }], ['Interface', 2, 'NEW', { due: 14, owner: null, by: 'customer' }],
];
const SEVERITY = ['MAJOR', 'MINOR', 'CRITICAL'] as const;
const made: { id: number; stage: Stage; age: number }[] = [];
const closing: number[] = [];
for (const [n, [discipline, caseNo, stage, o]] of PLAN.entries()) {
  const k = golden[discipline][caseNo];
  const go = (who: Ctx, action: string, i = {}) => C.act(who, id, action, i);
  const { id } = await C.createComment(as[o.by ?? 'reviewer'], { revisionId: await rev(MAIN[discipline]), text: k.similar_1.replace(/^(?:Reviewer (?:noted|observed)(?: that)?|Comment(?: highlighted| indicated)?:?|Observation:|Note:)\s*/i, '').replace(/^./, (c) => c.toUpperCase()),
    discipline, externalId: `NG2-${String(n + 1).padStart(3, '0')}`, location: `Sheet ${1 + (n % 4)}`, dueDate: o.due === undefined ? '' : day(o.due), confirmDuplicate: true, proposedResolution: n % 3 === 0 ? 'Correct the document and state the basis.' : '' });
  made.push({ id, stage, age: 4 + ((n * 7) % 24) });
  const owner = o.owner ? as[o.owner] : null;
  if (owner) await go(pm, 'ASSIGN', { responsibleId: owner.user.id });
  if (stage === 'NEW') continue;
  if (stage === 'WITHDRAWN') { await go(reviewer, 'MARK_WITHDRAWN', { reason: 'Raised on the wrong document' }); continue; }
  const worker = owner ?? engineer;
  await go(worker, 'START_REVIEW');
  if (stage === 'REVIEW') continue;
  // Half of the classifications come from the assistant's suggestion.
  if (n % 2 === 0) {
    const a = await A.runAi(worker, id, { kind: 'CLASSIFY' });
    const out = (await one(dbo, 'select output from ai_records where id = $1', [a.id]))!.output;
    await A.decideAi(worker, a.id, { decision: 'ACCEPT', category: out.category ?? discipline, severity: out.severity, priority: out.priority });
  } else await go(worker, 'CLASSIFY', { category: discipline, severity: SEVERITY[n % 3], priority: n % 3 === 2 ? 'URGENT' : 'HIGH' });
  if (stage === 'CLASSIFIED') continue;
  const body = `Agreed. ${k.resolution}`;
  if (n % 3 === 0) {
    const a = await A.runAi(worker, id, { kind: 'DRAFT' });
    const out = (await one(dbo, 'select output from ai_records where id = $1', [a.id]))!.output;
    if (out.insufficient) { await A.decideAi(worker, a.id, { decision: 'REJECT', rejectCode: 'MISSING_EVIDENCE', reason: 'No usable source' }); await go(worker, 'SAVE_RESPONSE', { body, disposition: 'ACCEPTED' }); }
    else await A.decideAi(worker, a.id, { decision: 'ACCEPT', body, disposition: 'ACCEPTED' });
  } else await go(worker, 'SAVE_RESPONSE', { body, disposition: n % 4 === 0 ? 'ACCEPTED_AS_NOTED' : 'ACCEPTED' });
  if (stage === 'RESPONSE') continue;
  if (stage === 'QUESTION' || stage === 'ANSWERED') {
    await go(worker, 'ASK_CLARIFICATION', { question: 'Which revision of the customer requirement applies here?' });
    if (stage === 'ANSWERED') await go(customer, 'ANSWER_CLARIFICATION', { clarificationId: (await one(dbo, 'select id from clarifications where comment_id = $1', [id]))!.id, answer: 'The latest issue applies. Please follow section 4.' });
    continue;
  }
  if (stage === 'DECISION') { await go(worker, 'TO_DECISION', { reason: 'Nothing to clarify' }); await go(worker, 'ADD_DECISION', { body: 'Follow the project specification', rationale: 'It is stricter than the vendor standard' }); continue; }
  if (stage === 'ACTION') { await go(worker, 'TO_ACTION', { reason: 'No decision needed' }); await go(worker, 'ADD_ACTION', { description: 'Update the document and issue it for review', assigneeId: worker.user.id, mandatory: 'on', dueDate: day(-1) }); continue; }
  await go(worker, 'TO_EVIDENCE', { reason: 'Nothing to clarify or decide' });
  if (stage === 'EVIDENCE') continue;
  await C.addEvidence(worker, id, { evidenceType: n % 2 ? 'Calculation' : 'Marked-up drawing' }, await keep(n % 2 ? 'calculation.pdf' : 'markup.pdf', makePdf([{ lines: ['Demonstration evidence', k.resolution.slice(0, 90)] }])));
  await go(worker, 'SUBMIT_APPROVAL');
  if (stage === 'APPROVAL') continue;
  if (stage === 'RETURNED') { await go(reviewer, 'RETURN', { reason: 'State the value and its source' }); continue; }
  await go(reviewer, 'APPROVE', { remarks: 'Checked' });
  if (n % 2) await go(customer, 'FEEDBACK', { verdict: 'ACCEPTED' });
  if (stage === 'CLOSED') closing.push(id);
}
// ---- Resolution sheets, then closure
for (const r of await q(dbo, `select distinct revision_id from comments where id = any($1)`, [closing])) {
  const s = await generateCrs(reviewer, { revisionId: r.revision_id });
  for (const step of ['SUBMIT', 'APPROVE', 'PUBLISH']) await crsAct(reviewer, s.id, step);
}
for (const id of closing) await C.act(reviewer, id, 'CLOSE', { reason: 'Verified against the approved response', governingRef: 'NG-SUB-02-EL-SPE-010' });
await A.runAi(engineer, made[0].id, { kind: 'SIMILAR' });
while (await runNextJob());

// ---- Spread the dates over the past weeks, so averages and histories look like a running project.
// Owner only, demo only: history is append-only for everyone else, and its triggers stay on afterwards.
await dbo.query('begin');
await dbo.query(`set local session_replication_role = replica`);
for (const m of made) {
  const start = `now() - make_interval(days => ${m.age})`, scale = m.stage === 'CLOSED' ? 0.15 : 0.04;
  const steps = (await q(dbo, 'select id from status_history where comment_id = $1 order by id', [m.id])).map((x) => x.id as number);
  await dbo.query(`update responses set created_at = ${start} + interval '6 hours' where comment_id = $1`, [m.id]);
  for (const [i, sid] of steps.entries()) await dbo.query(`update status_history set at = least(now(), ${start} + make_interval(days => $2::int, hours => $3::int)) where id = $1`, [sid, Math.floor(i * m.age * scale), 2 * i + 1]);
  await dbo.query(`update comments set created_at = ${start} where id = $1`, [m.id]);
  await dbo.query(`update closures set at = (select max(at) from status_history where comment_id = $1) where comment_id = $1`, [m.id]);
  await dbo.query(`update approvals set at = (select max(at) from status_history where comment_id = $1) where comment_id = $1`, [m.id]);
}
await dbo.query('commit');
console.log(`Added project NG-SUB-02 with ${made.length} comments, ${Object.values(golden).flat().length} earlier cases and 2 reference specifications.`);
await Promise.all([dbo.end(), pool.end()]);
process.exit(0);
