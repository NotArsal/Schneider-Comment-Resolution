'use client';
import { useRouter } from 'next/navigation';
import { startTransition, useEffect } from 'react';

/** Asks for the page again while something on it is still being made. */
export function Refresh({ every = 3000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) startTransition(() => router.refresh()); }, every);
    return () => clearInterval(t);
  }, [router, every]);
  return null;
}
