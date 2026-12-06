import Link from 'next/link';
import { Form } from '@/components/Form';
import { Empty, Section } from '@/components/ui';
import { can } from '@/lib/permissions.ts';
import { customers, listProjects } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';

export default async function Projects() {
  const u = await requireUser();
  const creator = can(u.role, 'project.create');
  const [projects, list] = await Promise.all([listProjects(u), creator ? customers(u) : []]);
  return (
    <>
      <div className="title"><h1>Projects</h1></div>
      <Section title="Your projects">
        {projects.length ? <div className="scroll"><table><thead><tr><th>Project</th><th>Customer</th><th>Open</th><th>All comments</th></tr></thead><tbody>{projects.map((p) => (
          <tr key={p.id}><td><Link href={`/projects/${p.id}`}>{p.code}</Link>{p.status === 'CLOSED' && <> <span className="tag off">Closed</span></>}<div>{p.name}</div><div className="muted">{p.description}</div></td><td>{p.customer}</td><td className="num">{p.open}</td><td className="num">{p.comments}</td></tr>))}</tbody></table></div>
          : <Empty>You are not in any project yet. An administrator can add you.</Empty>}
      </Section>
      {creator && <div style={{ maxWidth: 700 }}><Section title="Create a project"><Form to="projects" submit="Create project" busy="Creating">
        <div className="row"><label>Code<input name="code" required /></label><label>Customer<select name="customerId" required defaultValue=""><option value="" disabled>Choose</option>{list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div>
        <label>Name<input name="name" required /></label><label>Description<textarea name="description" rows={2} /></label>
      </Form></Section></div>}
    </>
  );
}
