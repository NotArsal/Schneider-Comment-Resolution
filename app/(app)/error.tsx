'use client';
import { useEffect } from 'react';

/** Shown when a page could not be built, for example while the database restarts. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <>
      <h1>This page could not be loaded</h1>
      <p>Nothing was changed. The platform may be restarting; try again in a moment. If it keeps happening, tell an administrator{error.digest ? ` and give them this code: ${error.digest}` : ''}.</p>
      <button className="btn main" onClick={reset}>Try again</button>
    </>
  );
}
