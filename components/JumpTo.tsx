'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ScopeProject } from './ProjectScope';

export function JumpTo({ projects }: { projects: ScopeProject[] }) {
  const router = useRouter();
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const raw = value.trim();
    if (!raw) return;
    const explicitCmt = raw.match(/^cmt-?0*([1-9]\d{0,8})$/i);
    if (explicitCmt) {
      setValue('');
      router.push(`/comments/${Number(explicitCmt[1])}`);
      return;
    }
    const proj = projects.find((p) => p.code.toLowerCase() === raw.toLowerCase());
    if (proj) {
      setValue('');
      router.push(`/projects/${proj.id}`);
      return;
    }
    const bareNum = raw.match(/^0*([1-9]\d{0,8})$/);
    if (bareNum) {
      setValue('');
      router.push(`/comments/${Number(bareNum[1])}`);
      return;
    }
    setValue('');
    router.push(`/comments?q=${encodeURIComponent(raw)}`);
  }

  return (
    <form className="topbar-jump" onSubmit={onSubmit} role="search" aria-label="Jump to record">
      <input
        ref={inputRef}
        type="search"
        list="jump-projects"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Jump to CMT-00012, doc, or project (/)"
        aria-label="Jump to comment, document, or project"
      />
      <datalist id="jump-projects">
        {projects.map((p) => (
          <option key={p.id} value={p.code}>{p.name}</option>
        ))}
      </datalist>
    </form>
  );
}
