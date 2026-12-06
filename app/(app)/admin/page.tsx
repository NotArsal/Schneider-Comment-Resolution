import { notFound } from 'next/navigation';
import { Form } from '@/components/Form';
import { Section } from '@/components/ui';
import { ROLES, can } from '@/lib/permissions.ts';
import { adminData, customers } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { CLOSURE_RULES, label, type ClosureRules } from '@/lib/workflow.ts';

export default async function Admin() {
  const u = await requireUser();
  if (!can(u.role, 'admin.access')) notFound();
  const [{ users, projects, members, customerRules }, list] = await Promise.all([adminData(u), customers(u)]);
  return (
    <>
      <div className="title"><h1>Users and access</h1></div>
      <Section title="Users"><div className="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th /></tr></thead><tbody>{users.map((x) => (
        <tr key={x.id}><td>{x.name}</td><td>{x.email}</td><td>{label(x.role)}{x.customer && `, ${x.customer}`}</td><td><span className={`tag ${x.active ? 'good' : 'off'}`}>{x.active ? 'Active' : 'Disabled'}</span>{x.sso && <span className="tag">Single sign-on</span>}</td>
          <td>{x.id !== u.id && <>
            <div className="row end"><Form to="admin/users" fixed={{ id: x.id, active: !x.active }} submit={x.active ? 'Disable' : 'Enable'} tone="plain" />
              {x.sso && x.role !== 'PLATFORM_ADMIN' && <Form to="admin/users" fixed={{ id: x.id, unlinkSso: true }} submit="Unlink single sign-on" tone="plain" />}</div>
            {x.role !== 'PLATFORM_ADMIN' && <details><summary>Set a new password</summary><Form to="admin/users" fixed={{ id: x.id }} submit="Set password"><label>New password, at least 12 characters<input name="password" type="password" required minLength={12} autoComplete="new-password" /></label><p className="muted">Their sessions end and they sign in with this password.</p></Form></details>}
          </>}</td></tr>))}</tbody></table></div></Section>
      <div className="halves">
        <Section title="Add a user"><Form to="admin/users" submit="Add user"><div className="row"><label>Name<input name="name" required /></label><label>Email<input name="email" type="email" required /></label></div>
          <div className="row"><label>Role<select name="role" required defaultValue="ENGINEER">{ROLES.filter((r) => r !== 'PLATFORM_ADMIN').map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></label><label>Customer (customer logins only)<select name="customerId" defaultValue=""><option value="">None</option>{list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div>
          <label>Password (12 characters or more)<input name="password" type="password" minLength={12} required autoComplete="new-password" /></label></Form></Section>
        <Section title="Add or change project access"><Form to="admin/members" submit="Save access"><div className="row"><label>Project<select name="projectId">{projects.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></label><label>User<select name="userId">{users.filter((x) => x.role !== 'PLATFORM_ADMIN' && x.id !== u.id).map((x) => <option key={x.id} value={x.id}>{x.name}, {label(x.role)}</option>)}</select></label></div>
          <label className="check"><input type="checkbox" name="canApprove" />May approve (project managers)</label><label className="check"><input type="checkbox" name="canClose" />May close (reviewers and project managers)</label></Form></Section>
      </div>
      <Section title="Closure conditions">
        <p className="muted">These three can be switched off for a customer or a project. An authorized person, an approved response, completed mandatory actions, resolved clarifications and a closure reason are always needed.</p>
        <div className="scroll"><table><thead><tr><th>Applies to</th><th>Evidence</th><th>Governing reference</th><th>CRS</th><th /></tr></thead><tbody>{customerRules.flatMap((cu) => [
          <RulesRow key={`c${cu.id}`} name={cu.name} rules={cu.closure_rules} own fixed={{ customerId: cu.id }} />,
          ...projects.filter((p) => p.customer_id === cu.id).map((p) => <RulesRow key={`p${p.id}`} name={p.code} rules={p.closure_rules ?? cu.closure_rules} own={!!p.closure_rules} fixed={{ projectId: p.id }} project />),
        ])}</tbody></table></div>
        <details><summary>Add a customer</summary><Form to="admin/customers" submit="Add customer"><label>Name<input name="name" required maxLength={200} /></label></Form></details>
      </Section>
      <Section title="Project access"><div className="scroll"><table><thead><tr><th>Project</th><th>User</th><th>Role</th><th>Extra rights</th><th /></tr></thead><tbody>{members.map((x) => (
        <tr key={`${x.project_id}-${x.user_id}`}><td>{x.code}</td><td>{x.name}</td><td>{label(x.role)}</td><td>{[x.can_approve && 'May approve', x.can_close && 'May close'].filter(Boolean).join(', ')}</td><td>{x.user_id !== u.id && <Form to="admin/members" fixed={{ projectId: x.project_id, userId: x.user_id, remove: true }} submit="Remove" tone="plain" />}</td></tr>))}</tbody></table></div></Section>
    </>
  );
}

function RulesRow({ name, rules, own, fixed, project }: { name: string; rules: ClosureRules; own: boolean; fixed: Record<string, number>; project?: boolean }) {
  const keys = Object.keys(CLOSURE_RULES) as (keyof ClosureRules)[];
  return (
    <tr><td>{project ? <span className="indent">{name}</span> : <strong>{name}</strong>}{project && <div className="muted indent">{own ? 'Its own conditions' : 'As the customer'}</div>}</td>
      {keys.map((k) => <td key={k}>{rules[k] ? 'Required' : <span className="tag warn">Not required</span>}</td>)}
      <td><details><summary>Change</summary><Form to="admin/closure-rules" fixed={fixed} submit="Save conditions" tone="plain">
        {project && <label className="check"><input type="checkbox" name="inherit" defaultChecked={!own} />Use the customer&apos;s conditions</label>}
        <div className="own">{keys.map((k) => <label className="check" key={k}><input type="checkbox" name={k} defaultChecked={rules[k]} />{CLOSURE_RULES[k]}</label>)}</div>
        <label>Reason<input name="reason" required minLength={5} /></label></Form></details></td></tr>
  );
}
