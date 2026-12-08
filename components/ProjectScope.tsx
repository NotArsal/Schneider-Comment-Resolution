'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

export type ScopeProject = { id: number; code: string; name: string };

export function ProjectScope({ projects }: { projects: ScopeProject[] }) {
  const router = useRouter();
  const path = usePathname();
  const search = useSearchParams();

  const pathMatch = path.match(/^\/projects\/(\d+)/)?.[1];
  const queryMatch = path === '/comments' ? search.get('project') : null;
  const current = pathMatch ?? queryMatch ?? '';

  function onChange(value: string) {
    if (path === '/comments') {
      const next = new URLSearchParams(search.toString());
      if (value) next.set('project', value);
      else next.delete('project');
      const qs = next.toString();
      router.push(qs ? `/comments?${qs}` : '/comments');
      return;
    }
    if (value) {
      const tab = pathMatch ? search.get('tab') : null;
      router.push(tab ? `/projects/${value}?tab=${encodeURIComponent(tab)}` : `/projects/${value}`);
    } else {
      router.push(path.startsWith('/projects/') ? '/projects' : '/');
    }
  }

  return (
    <div className="topbar-scope">
      <label>
        Project scope
        <select aria-label="Project scope" value={current} onChange={(e) => onChange(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.code}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
