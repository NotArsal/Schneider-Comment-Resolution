'use client';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export type TabItem = { id: string; label: string; count?: number; content: ReactNode };

/** Compact tab strip inside a panel. On print, every tab panel is shown. */
export function Tabs({ items, initial }: { items: TabItem[]; initial?: string }) {
  const first = items.find((t) => t.id === initial)?.id ?? items[0]?.id ?? '';
  const [active, setActive] = useState(first);
  const [prevInitial, setPrevInitial] = useState(initial);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  if (initial !== prevInitial) {
    setPrevInitial(initial);
    const next = items.find((t) => t.id === initial)?.id;
    if (next) setActive(next);
  }

  if (!items.length) return null;
  const current = items.some((t) => t.id === active) ? active : first;

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, idx: number) {
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = items.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    setActive(items[nextIdx].id);
    tabRefs.current[nextIdx]?.focus();
  }

  return (
    <section className="panel">
      <div className="tabs" role="tablist">
        {items.map((t, i) => {
          const on = t.id === current;
          return (
            <button
              key={t.id}
              ref={(el) => { tabRefs.current[i] = el; }}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`panel-${t.id}`}
              id={`tab-${t.id}`}
              tabIndex={on ? 0 : -1}
              className={`tab ${on ? 'active' : ''}`}
              onClick={() => setActive(t.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              {t.label}
              {t.count !== undefined && t.count > 0 && <span className="tab-count">{t.count}</span>}
            </button>
          );
        })}
      </div>
      {items.map((t) => (
        <div
          key={t.id}
          id={`panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`tab-${t.id}`}
          className="tab-panel"
          hidden={t.id !== current}
        >
          {t.content}
        </div>
      ))}
    </section>
  );
}
