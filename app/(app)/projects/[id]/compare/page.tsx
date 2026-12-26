import Link from 'next/link';
import { Empty, Overdue, Section, StatusTag, day } from '@/components/ui';
import { can } from '@/lib/permissions.ts';
import { projectDetail } from '@/lib/projects.ts';
import { compareRevisions, type CompareRow, type RepeatMatchKind, type RevisionComparison } from '@/lib/revisions.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

const VIEWS = ['all', 'new', 'repeated', 'unresolved', 'closed', 'superseded'] as const;
type ViewKey = (typeof VIEWS)[number];

const MATCH_TAG: Record<RepeatMatchKind, string> = {
  CARRIED_FORWARD: 'Carried forward',
  DUPLICATE_OF: 'Marked duplicate',
  EXTERNAL_ID: 'Same external ID',
  EXACT_TEXT: 'Same wording',
};

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 2147483648 ? n : 0;
}

function CompareTable({
  rows,
  fromRev,
  toRev,
  internal,
  empty,
}: {
  rows: CompareRow[];
  fromRev: string;
  toRev: string;
  internal: boolean;
  empty: string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Comment</th>
            <th>Revision</th>
            <th>Status &amp; change</th>
            <th>Lineage &amp; match</th>
            <th>Owner</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.side}-${r.id}`}>
              <td className="wide">
                <div className="cmt-text clamp">{r.rawText}</div>
                <div className="cmt-meta">
                  <Link className="cmt-id" href={`/comments/${r.id}`}>{r.ref}</Link>
                  {r.externalId && <span>{r.externalId}</span>}
                  <span>{r.discipline}</span>
                </div>
              </td>
              <td className="nowrap">
                <strong>Rev {r.rev}</strong>
                <div className="fine">
                  {r.side === 'FROM' ? `Baseline (${fromRev})` : `Target (${toRev})`}
                </div>
              </td>
              <td>
                <StatusTag status={r.status} />
                {r.statusDelta && (
                  <div className="fine" style={{ marginTop: 4 }}>
                    {r.statusDelta.summary}
                  </div>
                )}
                {internal && r.historyTrail && (
                  <div className="fine muted" style={{ marginTop: 2 }}>
                    {r.historyTrail}
                  </div>
                )}
                {internal && r.lastTransition?.reason && (
                  <div className="fine muted" style={{ marginTop: 2 }}>
                    {r.lastTransition.reason}
                  </div>
                )}
              </td>
              <td>
                {r.matchKind && (
                  <div style={{ marginBottom: 4 }}>
                    <span className={`tag ${r.matchKind === 'CARRIED_FORWARD' ? 'info' : 'warn'}`}>
                      {MATCH_TAG[r.matchKind]}
                    </span>
                  </div>
                )}
                {r.unresolvedState && (
                  <div style={{ marginBottom: 4 }}>
                    <span className={`tag ${r.unresolvedState === 'CARRIED_OPEN' ? 'info' : 'warn'}`}>
                      {r.unresolvedState === 'CARRIED_OPEN'
                        ? 'Carried forward · open'
                        : r.unresolvedState === 'OPEN_WITH_LINKED_TO'
                          ? 'Open · linked on target'
                          : 'Open · not carried forward'}
                    </span>
                  </div>
                )}
                {r.matchLabel && <div className="fine">{r.matchLabel}</div>}
                {r.unresolvedLabel && <div className="fine">{r.unresolvedLabel}</div>}
                {r.counterpart && (
                  <div className="fine" style={{ marginTop: 4 }}>
                    Counterpart:{' '}
                    <Link href={`/comments/${r.counterpart.id}`}>{r.counterpart.ref}</Link>{' '}
                    <span className="muted">(Rev {r.counterpart.rev} · {r.counterpart.statusLabel})</span>
                  </div>
                )}
                {r.lineage.length > 0 && (
                  <ul className="plain fine" style={{ marginTop: 4, marginBottom: 0 }}>
                    {r.lineage.map((l) => (
                      <li key={`${l.kind}-${l.id}`}>
                        <Link href={`/comments/${l.id}`}>{l.ref}</Link>{' '}
                        <span>— {l.label}</span>{' '}
                        <span className="muted">({label(l.status)})</span>
                      </li>
                    ))}
                  </ul>
                )}
                {!r.matchLabel && !r.unresolvedLabel && !r.counterpart && r.lineage.length === 0 && (
                  <span className="dim">No linked lineage</span>
                )}
              </td>
              <td className="nowrap">
                {r.responsible ?? <span className="dim">Unassigned</span>}
                {r.dueDate && (
                  <div className={r.overdue ? 'due-bad fine' : 'fine muted'}>
                    {day(r.dueDate)} {r.overdue && <Overdue />}
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function buildCompareHref(
  projectId: number,
  docId: number,
  fromId: number | null,
  toId: number | null,
  view: ViewKey,
): string {
  const params = new URLSearchParams();
  params.set('doc', String(docId));
  if (fromId !== null) params.set('from', String(fromId));
  if (toId !== null) params.set('to', String(toId));
  if (view !== 'all') params.set('view', view);
  return `/projects/${projectId}/compare?${params.toString()}`;
}

function buildExportHref(
  projectId: number,
  docId: number,
  fromId: number,
  toId: number,
  format: 'csv' | 'xlsx',
): string {
  const params = new URLSearchParams({
    doc: String(docId),
    from: String(fromId),
    to: String(toId),
    format,
  });
  return `/api/projects/${projectId}/compare/export?${params.toString()}`;
}

export default async function CompareRevisionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const u = await requireUser();
  const id = Number((await params).id);
  const safeId = Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0;
  const d = await orNotFound(projectDetail(u, safeId));
  const sp = await searchParams;

  const docsWithCount = d.documents.map((doc) => ({
    id: doc.id as number,
    number: doc.number as string,
    title: doc.title as string,
    revCount: d.revisions.filter((r) => r.document_id === doc.id).length,
  }));

  const rawView = first(sp.view) ?? 'all';
  const view: ViewKey = (VIEWS as readonly string[]).includes(rawView) ? (rawView as ViewKey) : 'all';

  if (docsWithCount.length === 0) {
    return (
      <>
        <div className="title">
          <h1>Compare revisions</h1>
          <span className="muted">{d.project.code} — {d.project.name}</span>
          <div className="push">
            <Link className="btn plain" href={`/projects/${safeId}?tab=documents`}>Back to documents</Link>
          </div>
        </div>
        <Section title="Document revision comparison">
          <Empty>No documents are available to compare in this project.</Empty>
        </Section>
      </>
    );
  }

  const parsedDoc = parsePositiveInt(first(sp.doc));
  const defaultDoc = docsWithCount.find((doc) => doc.revCount >= 2) ?? docsWithCount[0];
  const docId = parsedDoc !== undefined ? parsedDoc : defaultDoc.id;
  const fromRevId = parsePositiveInt(first(sp.from));
  const toRevId = parsePositiveInt(first(sp.to));

  const cmp: RevisionComparison = await orNotFound(compareRevisions(u, safeId, docId, fromRevId, toRevId));
  const canCompare = cmp.from !== null && cmp.to !== null;
  const canExport = can(u.role, 'export.full') || can(u.role, 'export.limited');

  const categories: { key: Exclude<ViewKey, 'all'>; title: string; count: number; empty: string; rows: CompareRow[] }[] = [
    {
      key: 'new',
      title: `New on Rev ${cmp.to?.rev ?? '–'}`,
      count: cmp.summary.new,
      empty: 'No new comments on the target revision.',
      rows: cmp.rows.new,
    },
    {
      key: 'repeated',
      title: `Repeated from Rev ${cmp.from?.rev ?? '–'}`,
      count: cmp.summary.repeated,
      empty: 'No comments on the target revision matched the baseline revision.',
      rows: cmp.rows.repeated,
    },
    {
      key: 'unresolved',
      title: `Unresolved from Rev ${cmp.from?.rev ?? '–'}`,
      count: cmp.summary.unresolved,
      empty: 'No unresolved comments remain from the baseline revision.',
      rows: cmp.rows.unresolved,
    },
    {
      key: 'closed',
      title: `Closed (Rev ${cmp.from?.rev ?? '–'}: ${cmp.summary.closedFrom}, Rev ${cmp.to?.rev ?? '–'}: ${cmp.summary.closedTo})`,
      count: cmp.summary.closed,
      empty: 'No closed comments on either selected revision.',
      rows: cmp.rows.closed,
    },
    {
      key: 'superseded',
      title: `Superseded (Rev ${cmp.from?.rev ?? '–'}: ${cmp.summary.supersededFrom}, Rev ${cmp.to?.rev ?? '–'}: ${cmp.summary.supersededTo})`,
      count: cmp.summary.superseded,
      empty: 'No superseded comments on either selected revision.',
      rows: cmp.rows.superseded,
    },
  ];

  const visibleCategories = view === 'all' ? categories : categories.filter((c) => c.key === view);

  return (
    <>
      <div className="title">
        <h1>Compare revisions</h1>
        <span className="muted">{cmp.project.code} — {cmp.project.name}</span>
        <div className="push">
          <Link className="btn plain" href={`/projects/${safeId}?tab=documents`}>Back to documents</Link>
          {canCompare && canExport && (
            <>
              <a className="btn plain" href={buildExportHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'csv')}>
                Download CSV
              </a>
              <a className="btn main" href={buildExportHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'xlsx')}>
                Download Excel
              </a>
            </>
          )}
        </div>
      </div>

      <div className="panel" style={{ display: 'grid', gap: 12 }}>
        {/* Separate GET form so switching documents resets baseline/target revisions cleanly */}
        <form method="get" action={`/projects/${safeId}/compare`} className="row" style={{ alignItems: 'end' }}>
          <label style={{ flex: '2 1 320px' }}>
            Document
            <select name="doc" defaultValue={String(cmp.document.id)}>
              {docsWithCount.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.number} — {doc.title} ({doc.revCount} revision{doc.revCount === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </label>
          <button className="btn plain" type="submit">Select document</button>
        </form>

        {canCompare && (
          <form method="get" action={`/projects/${safeId}/compare`} className="row" style={{ alignItems: 'end' }}>
            <input type="hidden" name="doc" value={cmp.document.id} />
            {view !== 'all' && <input type="hidden" name="view" value={view} />}
            <label style={{ flex: '1 1 220px' }}>
              Baseline revision (Rev A / From)
              <select name="from" defaultValue={String(cmp.from!.id)}>
                {cmp.revisions.map((r) => (
                  <option key={r.id} value={r.id}>
                    Rev {r.rev} · {label(r.status)}{r.effective_date ? ` · ${day(r.effective_date)}` : ''} ({r.comment_count})
                  </option>
                ))}
              </select>
            </label>
            <label style={{ flex: '1 1 220px' }}>
              Target revision (Rev B / To)
              <select name="to" defaultValue={String(cmp.to!.id)}>
                {cmp.revisions.map((r) => (
                  <option key={r.id} value={r.id}>
                    Rev {r.rev} · {label(r.status)}{r.effective_date ? ` · ${day(r.effective_date)}` : ''} ({r.comment_count})
                  </option>
                ))}
              </select>
            </label>
            <button className="btn main" type="submit">Compare</button>
          </form>
        )}

        <div className="fine muted" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
          <span><strong>{cmp.document.number}</strong> · {cmp.document.discipline} · {cmp.document.doc_type}</span>
          {cmp.from && (
            <span>
              Baseline Rev {cmp.from.rev}: {label(cmp.from.status)}, {label(cmp.from.approval_status)}
              {cmp.from.effective_date ? `, effective ${day(cmp.from.effective_date)}` : ''}
              {cmp.from.change_summary ? ` — ${cmp.from.change_summary}` : ''}
            </span>
          )}
          {cmp.to && (
            <span>
              Target Rev {cmp.to.rev}: {label(cmp.to.status)}, {label(cmp.to.approval_status)}
              {cmp.to.effective_date ? `, effective ${day(cmp.to.effective_date)}` : ''}
              {cmp.to.change_summary ? ` — ${cmp.to.change_summary}` : ''}
            </span>
          )}
        </div>
      </div>

      {!canCompare && cmp.revisions.length === 0 && (
        <Section title="No revisions registered">
          <Empty>This document has no revisions yet. Register revisions to compare comments across them.</Empty>
        </Section>
      )}

      {!canCompare && cmp.revisions.length === 1 && (
        <Section title={`Only one revision (Rev ${cmp.to!.rev})`}>
          <p className="note warn">
            {cmp.document.number} currently has only one revision (Rev {cmp.to!.rev}, {cmp.summary.totalTo} comment{cmp.summary.totalTo === 1 ? '' : 's'}).
            Register a second revision to compare new, repeated, unresolved, closed, and superseded comments.
          </p>
        </Section>
      )}

      {canCompare && cmp.sameRevision && (
        <p className="note warn">
          You selected the same revision (Rev {cmp.from!.rev}) for both baseline and target. Choose two different revisions to see differences between them.
        </p>
      )}

      {canCompare && (
        <>
          <div className="figures">
            <div>
              <strong>{cmp.summary.totalFrom}</strong>
              Total on Rev {cmp.from!.rev}
            </div>
            <div>
              <strong>{cmp.summary.totalTo}</strong>
              Total on Rev {cmp.to!.rev}
            </div>
            <Link href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'new')}>
              <strong>{cmp.summary.new}</strong>
              New
            </Link>
            <Link href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'repeated')}>
              <strong>{cmp.summary.repeated}</strong>
              Repeated
            </Link>
            <Link
              href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'unresolved')}
              className={cmp.summary.unresolved > 0 ? 'is-bad' : ''}
            >
              <strong>{cmp.summary.unresolved}</strong>
              Unresolved
            </Link>
            <Link href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'closed')}>
              <strong>{cmp.summary.closed}</strong>
              Closed
            </Link>
            <Link href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'superseded')}>
              <strong>{cmp.summary.superseded}</strong>
              Superseded
            </Link>
          </div>

          <nav className="subnav" aria-label="Comparison categories">
            <Link
              href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, 'all')}
              aria-current={view === 'all' ? 'page' : undefined}
            >
              All
              <span className="tab-count">{cmp.summary.totalFrom + cmp.summary.totalTo}</span>
            </Link>
            {categories.map((cat) => (
              <Link
                key={cat.key}
                href={buildCompareHref(safeId, cmp.document.id, cmp.from!.id, cmp.to!.id, cat.key)}
                aria-current={view === cat.key ? 'page' : undefined}
              >
                {label(cat.key)}
                <span className="tab-count">{cat.count}</span>
              </Link>
            ))}
          </nav>

          {visibleCategories.map((cat) => (
            <Section key={cat.key} title={`${cat.title} (${cat.count})`}>
              <CompareTable
                rows={cat.rows}
                fromRev={cmp.from!.rev}
                toRev={cmp.to!.rev}
                internal={cmp.internal}
                empty={cat.empty}
              />
            </Section>
          ))}
        </>
      )}
    </>
  );
}
