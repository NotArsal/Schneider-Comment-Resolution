'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function NavLink({ href, count = 0, what = 'unread', children }: { href: string; count?: number; what?: string; children: string }) {
  const path = usePathname();
  const here = href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
  return <Link href={href} aria-current={here ? 'page' : undefined}>{children}{count > 0 && <span className="count" aria-label={`${count} ${what}`}>{count > 99 ? '99+' : count}</span>}</Link>;
}
