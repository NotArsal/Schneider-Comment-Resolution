import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';
import { ActivityMenu, type MiniExport, type MiniNotice } from '@/components/ActivityMenu';
import { Form } from '@/components/Form';
import { JumpTo } from '@/components/JumpTo';
import { NavLink } from '@/components/NavLink';
import { ProjectScope, type ScopeProject } from '@/components/ProjectScope';
import type { User } from '@/lib/auth.ts';
import { listExports } from '@/lib/exports.ts';
import { openProposals } from '@/lib/governance.ts';
import { openAlerts } from '@/lib/monitor.ts';
import { listNotifications, unreadCount } from '@/lib/notify.ts';
import { can } from '@/lib/permissions.ts';
import { listProjects } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

async function ShellScopeControls({ user }: { user: User }) {
  const projects = await listProjects(user).catch(() => []);
  const scopeProjects: ScopeProject[] = projects.map((p) => ({ id: p.id as number, code: p.code as string, name: p.name as string }));
  return (
    <>
      <ProjectScope projects={scopeProjects} />
      <JumpTo projects={scopeProjects} />
    </>
  );
}

async function ShellActivityControl({ user, inProjects, canExport }: { user: User; inProjects: boolean; canExport: boolean }) {
  const [unread, rawNotices, rawExports] = await Promise.all([
    inProjects ? unreadCount(user).catch(() => 0) : 0,
    inProjects ? listNotifications(user).catch(() => []) : [],
    canExport ? listExports(user).catch(() => []) : [],
  ]);
  const miniNotices: MiniNotice[] = rawNotices.filter((n) => !n.read_at).slice(0, 5).map((n) => ({ id: n.id as number, link: n.link as string, message: n.message as string, code: (n.code as string | null) ?? null }));
  const miniExports: MiniExport[] = rawExports.slice(0, 4).map((e) => ({
    id: e.id as number,
    file_name: e.file_name as string,
    status: e.status as string,
    rows: e.rows as number | null,
    ready: e.status === 'READY' && !!e.mine && new Date(e.expires_at) > new Date(),
  }));
  return <ActivityMenu unread={unread} notices={miniNotices} exports={miniExports} />;
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const u = await requireUser();
  const inProjects = can(u.role, 'project.read');
  const internal = can(u.role, 'internal.read');
  const canExport = can(u.role, 'export.full') || can(u.role, 'export.limited') || can(u.role, 'audit.read');
  const showAdmin = can(u.role, 'audit.read') || can(u.role, 'retention.approve') || can(u.role, 'system.view') || can(u.role, 'admin.access');

  const [alerts, proposals] = await Promise.all([
    can(u.role, 'system.view') ? openAlerts(u).catch(() => 0) : 0,
    can(u.role, 'retention.approve') ? openProposals(u).catch(() => 0) : 0,
  ]);

  return (
    <div className="shell">
      <a className="skip" href="#main-content">Skip to main content</a>
      <aside className="side">
        <div className="brand">Schneider Electric<br /><span style={{ fontWeight: 400, fontSize: '0.84rem', color: '#9fc0ae' }}>Comment Platform</span></div>

        {inProjects && (
          <nav className="side-nav" aria-label="Main">
            <NavLink href="/">My Work</NavLink>
            <NavLink href="/comments">Comments</NavLink>
            <NavLink href="/projects">Projects</NavLink>
            {can(u.role, 'crs.generate') && <NavLink href="/crs">Resolution sheets</NavLink>}
            {internal && <NavLink href="/knowledge">Library</NavLink>}
          </nav>
        )}

        {showAdmin && (
          <nav className={`side-nav ${inProjects ? 'side-admin' : ''}`} aria-label="Administration">
            <span className="side-label">Administration</span>
            {can(u.role, 'audit.read') && <NavLink href="/audit">Audit log</NavLink>}
            {can(u.role, 'retention.approve') && <NavLink href="/records" count={proposals} what="removals to decide">Records</NavLink>}
            {can(u.role, 'system.view') && <NavLink href="/system" count={alerts} what="open alerts" urgent>System status</NavLink>}
            {can(u.role, 'admin.access') && <NavLink href="/admin">Users and roles</NavLink>}
          </nav>
        )}

        <div className={`who ${!showAdmin ? 'push-bottom' : ''}`}>
          <NavLink href="/account">{u.name}</NavLink>
          <span className="role">{label(u.role)}</span>
          <Form to="logout" submit="Sign out" busy="Signing out" tone="plain" />
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-inner">
            {inProjects && (
              <Suspense fallback={null}>
                <ShellScopeControls user={u} />
              </Suspense>
            )}
            <div className="topbar-actions">
              {(inProjects || canExport) && (
                <Suspense fallback={<Link className="topbar-btn" href="/activity">Activity</Link>}>
                  <ShellActivityControl user={u} inProjects={inProjects} canExport={canExport} />
                </Suspense>
              )}
              <Link className="topbar-btn" href="/guide">Help</Link>
              <Link className="topbar-btn" href="/account">Account</Link>
            </div>
          </div>
        </header>
        <main id="main-content">{children}</main>
      </div>
    </div>
  );
}
