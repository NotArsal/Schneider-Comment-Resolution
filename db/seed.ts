// Demo data. Every name, project and comment here is invented.
import type pg from 'pg';
import { hashPassword } from '../lib/passwords.ts';
import { normalize } from '../lib/text.ts';

export async function seed(c: pg.Client) {
  const ins = async (table: string, row: Record<string, unknown>): Promise<number> => {
    const keys = Object.keys(row);
    const { rows } = await c.query(
      `insert into ${table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row));
    return rows[0].id;
  };

  if (!process.env.DEMO_PASSWORD) throw new Error('Set DEMO_PASSWORD in .env.local first: every demo user gets it.');
  const password_hash = await hashPassword(process.env.DEMO_PASSWORD);
  const north = await ins('customers', { name: 'Northgrid Utilities' });
  const helio = await ins('customers', { name: 'Helio Data Centers' });

  const user = (email: string, name: string, role: string, customer_id: number | null = null) =>
    ins('users', { email: `${email}@demo.test`, name, role, customer_id, password_hash });
  const engineer = await user('engineer', 'Demo Engineer', 'ENGINEER');
  const engineer2 = await user('engineer2', 'Second Engineer', 'ENGINEER');
  const reviewer = await user('reviewer', 'Demo Reviewer', 'REVIEWER');
  const pm = await user('pm', 'Demo Project Manager', 'PROJECT_MANAGER');
  const customer = await user('customer', 'Northgrid Consultant', 'CUSTOMER', north);
  const auditor = await user('auditor', 'Demo Auditor', 'AUDITOR');
  const admin = await user('admin', 'Demo Administrator', 'ADMIN');
  await user('platform', 'Platform Administrator', 'PLATFORM_ADMIN');
  const outsider = await user('outsider', 'Helio Engineer', 'ENGINEER');

  const project = (customer_id: number, code: string, name: string, description: string) =>
    ins('projects', { customer_id, code, name, description, created_by: pm });
  const sub = await project(north, 'NG-SUB-01', '132/33 kV Substation Upgrade', 'Switchgear, protection and control replacement.');
  const old = await project(north, 'NG-SUB-00', 'Riverside Substation (completed)', 'Reference project for approved resolutions.');
  const dc = await project(helio, 'HD-DC-07', 'Data Center Power Train', 'Restricted to the Helio team.');

  const member = (project_id: number, user_id: number, can_close = false) =>
    c.query('insert into project_members (project_id, user_id, can_close) values ($1, $2, $3)', [project_id, user_id, can_close]);
  for (const p of [sub, old]) {
    for (const u of [engineer, engineer2, pm, customer, auditor, admin]) await member(p, u);
    await member(p, reviewer, true);
  }
  await member(dc, outsider);

  const doc = (project_id: number, number: string, title: string, doc_type: string, discipline: string) =>
    ins('documents', { project_id, number, title, doc_type, discipline, created_by: pm, edms_url: `edms://${number}` });
  const rev = (document_id: number, r: string, status: string, effective_date: string) =>
    ins('revisions', { document_id, rev: r, status, effective_date, created_by: pm, change_summary: r === 'A' ? 'First issue' : 'Updated after review' });

  const sld = await doc(sub, 'NG-SUB-01-EL-SLD-001', 'Main Single Line Diagram', 'Drawing', 'Electrical');
  await rev(sld, 'A', 'SUPERSEDED', '2026-08-10');
  const sldB = await rev(sld, 'B', 'CURRENT', '2026-10-05');
  const ctl = await doc(sub, 'NG-SUB-01-IC-PHI-002', 'Control Philosophy', 'Report', 'Instrumentation & Control');
  const ctlA = await rev(ctl, 'A', 'CURRENT', '2026-09-18');
  const civ = await doc(sub, 'NG-SUB-01-CV-DWG-003', 'Transformer Foundation Plan', 'Drawing', 'Structural');
  const civA = await rev(civ, 'A', 'CURRENT', '2026-09-25');
  const oldSld = await doc(old, 'NG-SUB-00-EL-SLD-001', 'Riverside Single Line Diagram', 'Drawing', 'Electrical');
  const oldSldC = await rev(oldSld, 'C', 'CURRENT', '2025-06-01');
  const oldCtl = await doc(old, 'NG-SUB-00-IC-PHI-001', 'Riverside Control Philosophy', 'Report', 'Instrumentation & Control');
  const oldCtlB = await rev(oldCtl, 'B', 'CURRENT', '2025-05-12');
  const dcSld = await doc(dc, 'HD-DC-07-EL-SLD-001', 'Data Hall Single Line Diagram', 'Drawing', 'Electrical');
  const dcSldA = await rev(dcSld, 'A', 'CURRENT', '2026-07-01');

  const comment = async (p: { customer_id: number; project_id: number; document_id: number; revision_id: number; discipline: string; text: string; by: number } & Record<string, unknown>) => {
    const { text, by, ...rest } = p;
    const id = await ins('comments', { source: 'MANUAL', raw_text: text, normalized_text: normalize(text), created_by: by, ...rest });
    await ins('status_history', { comment_id: id, to_status: (rest.status as string) ?? 'NEW', action: 'SEED', user_id: by });
    await ins('audit_log', { user_id: by, project_id: p.project_id, entity: 'comment', entity_id: id, action: 'CREATE', new_value: JSON.stringify({ text, source: 'seed' }) });
    return id;
  };
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  const S = { customer_id: north, project_id: sub };
  await comment({ ...S, document_id: sld, revision_id: sldB, discipline: 'Electrical', by: customer, source: 'CUSTOMER', external_id: 'NG-C-101', due_date: inDays(5), responsible_id: engineer, location: 'Sheet 2, bus section B', package_system: '33 kV Switchgear',
    text: 'Short circuit rating of the 33 kV switchgear busbar shown as 25 kA is lower than the fault level study result of 31.5 kA.' });
  await comment({ ...S, document_id: sld, revision_id: sldB, discipline: 'Electrical', by: reviewer, external_id: 'NG-C-102', due_date: inDays(-3), responsible_id: engineer2, location: 'Sheet 1, feeder F4', package_system: '33 kV Switchgear',
    text: 'Feeder F4 current transformer ratio and accuracy class are not suitable for the protection relay shown.' });
  await comment({ ...S, document_id: ctl, revision_id: ctlA, discipline: 'Instrumentation & Control', by: customer, source: 'CUSTOMER', external_id: 'NG-C-103', due_date: inDays(12), location: 'Section 4.2', package_system: 'SCADA',
    text: 'SCADA Modbus register mapping for breaker status and remote control mode is not provided.' });
  await comment({ ...S, document_id: civ, revision_id: civA, discipline: 'Structural', by: reviewer, external_id: 'NG-C-104', due_date: inDays(20), location: 'Section A-A',
    text: 'Anchor bolt embedment depth for the transformer foundation is not stated on the drawing.' });

  // Closed cases from the reference project: the knowledge base the AI may use.
  const solved = async (p: { document_id: number; revision_id: number; discipline: string; problem: string; resolution: string; governing_ref: string; state: string }, project_id = old, customer_id = north) => {
    const id = await comment({ customer_id, project_id, document_id: p.document_id, revision_id: p.revision_id, discipline: p.discipline, text: p.problem, by: reviewer, status: 'CLOSED', evidence_required: false, governing_ref: p.governing_ref, category: p.discipline, severity: 'MAJOR', priority: 'HIGH' });
    const response_id = await ins('responses', { comment_id: id, version: 1, body: p.resolution, state: 'APPROVED', created_by: engineer });
    await ins('approvals', { comment_id: id, kind: 'TECHNICAL', outcome: 'APPROVED', response_id, user_id: reviewer });
    await ins('closures', { comment_id: id, reason: 'Resolved and verified on site.', governing_ref: p.governing_ref, response_id, user_id: reviewer });
    await ins('knowledge', { comment_id: id, project_id, revision_id: p.revision_id, discipline: p.discipline, problem: p.problem, resolution: p.resolution, governing_ref: p.governing_ref, state: p.state, reviewed_by: reviewer, reviewed_at: new Date() });
  };
  const oldE = { document_id: oldSld, revision_id: oldSldC, discipline: 'Electrical' };
  await solved({ ...oldE, state: 'APPROVED', governing_ref: 'Fault Level Study NG-00-ST-004 Rev 2',
    problem: 'Switchgear busbar short circuit rating is lower than the fault level study value.',
    resolution: 'The busbar short-time withstand rating was raised to the next standard value above the calculated fault level. The single line diagram, switchgear datasheet and type test certificate reference were updated to match the fault level study.' });
  await solved({ ...oldE, state: 'APPROVED', governing_ref: 'Protection Philosophy NG-00-PR-001 Rev 1',
    problem: 'Current transformer ratio and accuracy class not suitable for the protection relay of the feeder.',
    resolution: 'CT sizing was recalculated for the relay burden and maximum through-fault current. The CT ratio and accuracy class were revised on the single line diagram and the CT sizing calculation was attached.' });
  await solved({ ...oldE, state: 'DRAFT', governing_ref: 'Cable Sizing Procedure NG-00-EL-010',
    problem: 'Cable size of outgoing feeder is undersized for the full load current.',
    resolution: 'Cable size was increased after derating for grouping and ambient temperature.' });
  await solved({ document_id: oldCtl, revision_id: oldCtlB, discipline: 'Instrumentation & Control', state: 'APPROVED', governing_ref: 'SCADA Interface Specification NG-00-IC-005',
    problem: 'Modbus register mapping for SCADA breaker status is missing.',
    resolution: 'The Modbus register map was added as an appendix, covering breaker position, remote or local mode and trip alarms, and was agreed with the SCADA vendor.' });
  // Restricted: must never appear for Northgrid users (12.3).
  await solved({ document_id: dcSld, revision_id: dcSldA, discipline: 'Electrical', state: 'APPROVED', governing_ref: 'HD-CONFIDENTIAL-STUDY-9',
    problem: 'Switchgear busbar short circuit rating is lower than the fault level study for the data hall.',
    resolution: 'HELIO-RESTRICTED: current limiting reactors were added upstream of the data hall switchgear.' }, dc, helio);
}
