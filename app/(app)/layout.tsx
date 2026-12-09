import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';
import { ActivityMenu } from '@/components/ActivityMenu';
import { Form } from '@/components/Form';
import { JumpTo } from '@/components/JumpTo';
import { NavLink } from '@/components/NavLink';
import { ProjectScope, type ScopeProject } from '@/components/ProjectScope';
import type { User } from '@/lib/auth.ts';
import { orLog } from '@/lib/errors.ts';
import { openProposals } from '@/lib/governance.ts';
import { openAlerts } from '@/lib/monitor.ts';
import { unreadCount } from '@/lib/notify.ts';
import { can } from '@/lib/permissions.ts';
import { listProjectScopes } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

async function ShellScopeControls({ user }: { user: User }) {
  const scopeProjects: ScopeProject[] = await listProjectScopes(user).catch(orLog('header projects', []));
  return (
    <>
      <ProjectScope projects={scopeProjects} />
      <JumpTo projects={scopeProjects} />
    </>
  );
}

// Only the count here: the menu loads its lists when it is opened (GET /api/activity).
async function ShellActivityControl({ user, inProjects }: { user: User; inProjects: boolean }) {
  const unread = inProjects ? await unreadCount(user).catch(orLog('header unread', 0)) : 0;
  return <ActivityMenu unread={unread} />;
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const u = await requireUser();
  const inProjects = can(u.role, 'project.read');
  const internal = can(u.role, 'internal.read');
  const canExport = can(u.role, 'export.full') || can(u.role, 'export.limited') || can(u.role, 'audit.read');
  const showAdmin = can(u.role, 'audit.read') || can(u.role, 'retention.approve') || can(u.role, 'system.view') || can(u.role, 'admin.access');

  const [alerts, proposals] = await Promise.all([
    can(u.role, 'system.view') ? openAlerts(u).catch(orLog('header alerts', 0)) : 0,
    can(u.role, 'retention.approve') ? openProposals(u).catch(orLog('header removals', 0)) : 0,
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
            <NavLink href="/crs">Resolution sheets</NavLink>{/* the page is for everyone here: customers read the published sheets */}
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
                  <ShellActivityControl user={u} inProjects={inProjects} />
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
