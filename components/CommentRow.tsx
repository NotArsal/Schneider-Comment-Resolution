'use client';
import { useRouter } from 'next/navigation';
import type { MouseEvent, ReactNode } from 'react';

export function CommentRow({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  function onClick(e: MouseEvent<HTMLTableRowElement>) {
    if ((e.target as HTMLElement).closest('a, button, input, select, textarea, label')) return;
    if (window.getSelection()?.toString()) return;
    router.push(href);
  }
  return <tr className={`clickable ${className ?? ''}`} onClick={onClick}>{children}</tr>;
}
