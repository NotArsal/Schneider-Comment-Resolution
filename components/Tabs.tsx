'use client';
import { useState, type ReactNode } from 'react';

export type TabItem = { id: string; label: string; count?: number; content: ReactNode };

/** Compact tab strip inside a panel. On print, every tab panel is shown. */
export function Tabs({ items, initial }: { items: TabItem[]; initial?: string }) {
  const first = items.find((t) => t.id === initial)?.id ?? items[0]?.id ?? '';
  const [active, setActive] = useState(first);
  if (!items.length) return null;
  const current = items.some((t) => t.id === active) ? active : first;

  return (
    <section className="panel">
      <div className="tabs" role="tablist">
        {items.map((t) => {
          const on = t.id === current;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`panel-${t.id}`}
              id={`tab-${t.id}`}
              className={`tab ${on ? 'active' : ''}`}
              onClick={() => setActive(t.id)}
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
