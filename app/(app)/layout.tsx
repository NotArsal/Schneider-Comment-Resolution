import type { ReactNode } from 'react';
import { Form } from '@/components/Form';
import { NavLink } from '@/components/NavLink';
import { openProposals } from '@/lib/governance.ts';
import { can } from '@/lib/permissions.ts';
import { openAlerts } from '@/lib/monitor.ts';
import { unreadCount } from '@/lib/notify.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const u = await requireUser();
  const inProjects = can(u.role, 'project.read');
  const internal = can(u.role, 'internal.read');
  const [unread, alerts, proposals] = await Promise.all([inProjects ? unreadCount(u) : 0, can(u.role, 'system.view') ? openAlerts(u) : 0, can(u.role, 'retention.approve') ? openProposals(u) : 0]);
  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="brand">Engineering Comment Platform</div>
        {inProjects && <><NavLink href="/">Home</NavLink><NavLink href="/inbox" count={unread}>Inbox</NavLink><NavLink href="/comments">Comments</NavLink><NavLink href="/projects">Projects</NavLink><NavLink href="/crs">Resolution sheets</NavLink></>}
        {internal && <NavLink href="/knowledge">Knowledge</NavLink>}
        {can(u.role, 'audit.read') && <NavLink href="/audit">Audit trail</NavLink>}
        {can(u.role, 'admin.access') && <NavLink href="/admin">Users and access</NavLink>}
        {can(u.role, 'retention.approve') && <NavLink href="/records" count={proposals} what="removals to decide">Records</NavLink>}
        {can(u.role, 'system.view') && <NavLink href="/system" count={alerts} what="open alerts">System status</NavLink>}
        <NavLink href="/guide">Guide</NavLink>
        <div className="who"><NavLink href="/account">{u.name}</NavLink><span className="role">{label(u.role)}</span><Form to="logout" submit="Sign out" busy="Signing out" tone="plain" /></div>
      </nav>
      <main>{children}</main>
    </div>
  );
}
