'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export type DocCategoryRow = {
  id: number;
  project_id: number;
  doc_category: string;
  precedence_rank: number;
  updated_at: string;
  updated_by_name: string | null;
};

export type ProjectDocRow = {
  id: number;
  number: string;
  title: string;
  doc_type: string;
  doc_category: string | null;
  precedence_rank: number | null;
};

export type ConflictSide = {
  document_id: number;
  document_number: string;
  title: string;
  rev: string;
  doc_category: string | null;
  precedence_rank: number | null;
  page: number | null;
  clause: string | null;
  requirement_id: string | null;
  values: string[];
  excerpt: string;
  chunk_id: number | null;
};

export type ConflictRow = {
  id: number;
  project_id: number;
  unit: string;
  precedence_status: 'superseded' | 'ambiguous_equal_rank';
  status: 'pending' | 'accepted' | 'modified' | 'rejected';
  resolution_note: string | null;
  resolved_value: string | null;
  target_crs_id: number | null;
  target_comment_id: number | null;
  target_crs_field: string | null;
  decided_by: number | null;
  decided_by_name: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
  winning_doc_id: number | null;
  winning_doc_number: string | null;
  superseded_doc_id: number | null;
  superseded_doc_number: string | null;
  side_a: ConflictSide;
  side_b: ConflictSide;
};

export type EditableCrsOption = {
  id: number;
  number: string;
  rev: string;
  version: number;
  status: string;
};

type FilterKey =
  | 'all'
  | 'pending'
  | 'ambiguous_equal_rank'
  | 'superseded'
  | 'accepted'
  | 'modified'
  | 'rejected';

const CRS_FIELDS = [
  { value: 'conflict_resolution', label: 'Conflict resolution' },
  { value: 'governing_ref', label: 'Governing reference' },
  { value: 'reference_clause', label: 'Reference clause' },
  { value: 'reference_page', label: 'Reference page' },
  { value: 'location', label: 'Location' },
] as const;

const FILTER_OPTIONS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Pending' },
  { key: 'ambiguous_equal_rank', label: 'Ambiguous (equal rank)' },
  { key: 'superseded', label: 'Superseded' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'modified', label: 'Modified' },
  { key: 'rejected', label: 'Rejected' },
];

const fmtWhen = (iso: string | null) => (iso ? iso.slice(0, 16).replace('T', ' ') : '');

function summarizeSide(side: ConflictSide, unit: string): string {
  const parts = [side.document_number];
  if (side.clause) parts.push(`Clause ${side.clause}`);
  if (side.page) parts.push(`p. ${side.page}`);
  const vals = Array.isArray(side.values) && side.values.length ? side.values.join(', ') : '';
  return vals ? `${parts.join(', ')} (${vals} ${unit})` : parts.join(', ');
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json', ...(init.headers ?? {}) } : init?.headers,
    });
    const body = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
    if (!res.ok) {
      return { ok: false, error: body?.error ?? `Request failed (${res.status}).` };
    }
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, error: 'The server could not be reached. Check your connection and try again.' };
  }
}

export function TraceabilityPanel({
  projectId,
  initialDocuments,
  initialCategories,
  initialConflicts,
  editableCrs,
  canManage,
  closed,
}: {
  projectId: number;
  initialDocuments: ProjectDocRow[];
  initialCategories: DocCategoryRow[];
  initialConflicts: ConflictRow[];
  editableCrs: EditableCrsOption[];
  canManage: boolean;
  closed: boolean;
}) {
  const router = useRouter();
  const writable = canManage && !closed;

  const [categories, setCategories] = useState<DocCategoryRow[]>(initialCategories);
  const [conflicts, setConflicts] = useState<ConflictRow[]>(initialConflicts);
  const [docEdits, setDocEdits] = useState<Record<number, { docCategory: string; precedenceRank: string }>>(() =>
    Object.fromEntries(
      initialDocuments.map((doc) => [
        doc.id,
        {
          docCategory: doc.doc_category ?? '',
          precedenceRank: doc.precedence_rank === null ? '' : String(doc.precedence_rank),
        },
      ]),
    ),
  );

  // Project category form state
  const [newCatName, setNewCatName] = useState('');
  const [newCatRank, setNewCatRank] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [removingCatId, setRemovingCatId] = useState<number | null>(null);
  const [catError, setCatError] = useState('');
  const [catNotice, setCatNotice] = useState('');

  // Per-document save state
  const [savingDocId, setSavingDocId] = useState<number | null>(null);
  const [docErrors, setDocErrors] = useState<Record<number, string>>({});
  const [docNotices, setDocNotices] = useState<Record<number, string>>({});

  // Conflict scan & filter state
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanNotice, setScanNotice] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  const categoryListId = `doc-categories-${projectId}`;

  async function refreshConflictsAndScan(runScan: boolean): Promise<string | null> {
    if (runScan && writable) {
      setScanning(true);
      const scanRes = await apiJson<{ scannedChunks: number; detected: number; inserted: number; updated: number }>(
        `/api/projects/${projectId}/conflicts/scan`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setScanning(false);
      if (!scanRes.ok) return scanRes.error;
      setScanNotice(
        `Scanned ${scanRes.data.scannedChunks} passage${scanRes.data.scannedChunks === 1 ? '' : 's'}: ${scanRes.data.detected} conflict${scanRes.data.detected === 1 ? '' : 's'} detected (${scanRes.data.inserted} new, ${scanRes.data.updated} updated).`,
      );
    }
    const listRes = await apiJson<ConflictRow[]>(`/api/projects/${projectId}/conflicts`);
    if (!listRes.ok) return listRes.error;
    setConflicts(listRes.data);
    return null;
  }

  async function refreshCategories() {
    const res = await apiJson<DocCategoryRow[]>(`/api/projects/${projectId}/doc-categories`);
    if (res.ok) setCategories(res.data);
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    setCatError('');
    setCatNotice('');
    const trimmed = newCatName.trim();
    const rankNum = Number(newCatRank);
    if (!trimmed) {
      setCatError('Document category is required.');
      return;
    }
    if (newCatRank.trim() === '' || !Number.isInteger(rankNum) || rankNum < 0) {
      setCatError('Precedence rank must be a non-negative whole number (lower number = higher precedence).');
      return;
    }
    setCatBusy(true);
    const saveRes = await apiJson<DocCategoryRow>(`/api/projects/${projectId}/doc-categories`, {
      method: 'POST',
      body: JSON.stringify({ docCategory: trimmed, precedenceRank: rankNum }),
    });
    if (!saveRes.ok) {
      setCatBusy(false);
      setCatError(saveRes.error);
      return;
    }
    setNewCatName('');
    setNewCatRank('');
    await refreshCategories();
    const scanErr = await refreshConflictsAndScan(true);
    setCatBusy(false);
    if (scanErr) setCatError(`Category saved, but conflict refresh failed: ${scanErr}`);
    else setCatNotice(`Saved "${saveRes.data.doc_category}" (rank ${saveRes.data.precedence_rank}) and refreshed conflicts.`);
    router.refresh();
  }

  async function handleRemoveCategory(cat: DocCategoryRow) {
    setCatError('');
    setCatNotice('');
    setRemovingCatId(cat.id);
    const res = await apiJson<{ ok: true }>(`/api/projects/${projectId}/doc-categories/remove`, {
      method: 'POST',
      body: JSON.stringify({ categoryId: cat.id }),
    });
    if (!res.ok) {
      setRemovingCatId(null);
      setCatError(res.error);
      return;
    }
    await refreshCategories();
    const scanErr = await refreshConflictsAndScan(true);
    setRemovingCatId(null);
    if (scanErr) setCatError(`Category removed, but conflict refresh failed: ${scanErr}`);
    else setCatNotice(`Removed "${cat.doc_category}" and refreshed conflicts.`);
    router.refresh();
  }

  async function handleSaveDoc(doc: ProjectDocRow) {
    const edit = docEdits[doc.id] ?? { docCategory: '', precedenceRank: '' };
    setDocErrors((prev) => ({ ...prev, [doc.id]: '' }));
    setDocNotices((prev) => ({ ...prev, [doc.id]: '' }));
    const rawRank = edit.precedenceRank.trim();
    let parsedRank: number | null = null;
    if (rawRank !== '') {
      const n = Number(rawRank);
      if (!Number.isInteger(n) || n < 0) {
        setDocErrors((prev) => ({
          ...prev,
          [doc.id]: 'Precedence rank must be a non-negative whole number (lower = higher precedence).',
        }));
        return;
      }
      parsedRank = n;
    }

    setSavingDocId(doc.id);
    const saveRes = await apiJson<{ ok: true; id: number; docCategory: string | null; precedenceRank: number | null }>(
      `/api/documents/${doc.id}/precedence`,
      {
        method: 'POST',
        body: JSON.stringify({
          docCategory: edit.docCategory.trim() || null,
          precedenceRank: parsedRank,
        }),
      },
    );
    if (!saveRes.ok) {
      setSavingDocId(null);
      setDocErrors((prev) => ({ ...prev, [doc.id]: saveRes.error }));
      return;
    }
    const scanErr = await refreshConflictsAndScan(true);
    setSavingDocId(null);
    if (scanErr) {
      setDocErrors((prev) => ({ ...prev, [doc.id]: `Saved precedence, but conflict refresh failed: ${scanErr}` }));
    } else {
      setDocNotices((prev) => ({ ...prev, [doc.id]: 'Saved & conflicts refreshed' }));
    }
    router.refresh();
  }

  async function handleManualScan() {
    setScanError('');
    setScanNotice('');
    const err = await refreshConflictsAndScan(true);
    if (err) setScanError(err);
  }

  async function handleConflictUpdated(updated: ConflictRow): Promise<string | null> {
    setConflicts((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)));
    const listRes = await apiJson<ConflictRow[]>(`/api/projects/${projectId}/conflicts`);
    if (!listRes.ok) {
      setScanError(`Assessment saved, but refreshing the conflicts list failed: ${listRes.error}`);
      router.refresh();
      return listRes.error;
    }
    setConflicts(listRes.data);
    router.refresh();
    return null;
  }

  const anyPrecedenceBusy = catBusy || removingCatId !== null || savingDocId !== null || scanning;

  const countFor = (key: FilterKey) => {
    if (key === 'all') return conflicts.length;
    if (key === 'ambiguous_equal_rank' || key === 'superseded') {
      return conflicts.filter((c) => c.precedence_status === key).length;
    }
    return conflicts.filter((c) => c.status === key).length;
  };

  const visibleConflicts = conflicts.filter((c) => {
    if (filter === 'all') return true;
    if (filter === 'ambiguous_equal_rank' || filter === 'superseded') {
      return c.precedence_status === filter;
    }
    return c.status === filter;
  });

  return (
    <>
      <section className="panel" aria-labelledby="precedence-heading">
        <div className="panel-head">
          <h2 id="precedence-heading">Document categories and precedence</h2>
          <span className="fine">Lower number = higher precedence (e.g., rank 1 overrides rank 2)</span>
        </div>

        <p className="muted">
          Configure document category ranks for this project, or override a specific document&apos;s category and rank below.
          Saving updates precedence and immediately refreshes detected conflicts.
        </p>

        {categories.length > 0 && (
          <div className="scroll" style={{ marginBottom: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  <th className="num">Precedence rank</th>
                  <th>Updated</th>
                  {writable && <th />}
                </tr>
              </thead>
              <tbody>
                {categories.map((cat) => (
                  <tr key={cat.id}>
                    <td><strong>{cat.doc_category}</strong></td>
                    <td className="num">{cat.precedence_rank}</td>
                    <td className="muted">{cat.updated_by_name ? `${cat.updated_by_name}, ` : ''}{fmtWhen(cat.updated_at)}</td>
                    {writable && (
                      <td className="num">
                        <button
                          type="button"
                          className="btn plain"
                          style={{ padding: '3px 10px', minHeight: 28, fontSize: '0.82rem' }}
                          disabled={removingCatId === cat.id || anyPrecedenceBusy}
                          onClick={() => handleRemoveCategory(cat)}
                        >
                          {removingCatId === cat.id ? 'Removing…' : 'Remove'}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {writable && (
          <form className="cat-form" onSubmit={handleSaveCategory}>
            <label>
              Document category
              <input
                type="text"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="Enter category name"
                maxLength={100}
                disabled={anyPrecedenceBusy}
              />
            </label>
            <label className="rank-field">
              Precedence rank
              <input
                type="number"
                min={0}
                step={1}
                value={newCatRank}
                onChange={(e) => setNewCatRank(e.target.value)}
                placeholder="0, 1, 2…"
                disabled={anyPrecedenceBusy}
              />
            </label>
            <button type="submit" className="btn plain" disabled={anyPrecedenceBusy}>
              {catBusy ? 'Saving…' : 'Save category rank'}
            </button>
          </form>
        )}
        {catError && <p className="alert" role="alert" style={{ marginBottom: 10 }}>{catError}</p>}
        {catNotice && <p className="note good" role="status" style={{ marginBottom: 10 }}>{catNotice}</p>}

        <datalist id={categoryListId}>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.doc_category} />
          ))}
        </datalist>

        {initialDocuments.length === 0 ? (
          <p className="muted">No documents registered yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Document type</th>
                  <th>Category (<code>doc_category</code>)</th>
                  <th>Precedence rank</th>
                  {writable && <th />}
                </tr>
              </thead>
              <tbody>
                {initialDocuments.map((doc) => {
                  const edit = docEdits[doc.id] ?? { docCategory: '', precedenceRank: '' };
                  const isSaving = savingDocId === doc.id;
                  const err = docErrors[doc.id];
                  const notice = docNotices[doc.id];
                  return (
                    <tr key={doc.id}>
                      <td className="nowrap">
                        <strong>{doc.number}</strong>
                        <div className="muted" style={{ fontSize: '0.82rem' }}>{doc.title}</div>
                      </td>
                      <td className="muted">{doc.doc_type}</td>
                      <td>
                        {writable ? (
                          <input
                            type="text"
                            className="inline-input"
                            list={categoryListId}
                            aria-label={`Category for ${doc.number}`}
                            value={edit.docCategory}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDocNotices((prev) => ({ ...prev, [doc.id]: '' }));
                              setDocEdits((prev) => {
                                const cur = prev[doc.id] ?? {
                                  docCategory: doc.doc_category ?? '',
                                  precedenceRank: doc.precedence_rank === null ? '' : String(doc.precedence_rank),
                                };
                                return { ...prev, [doc.id]: { ...cur, docCategory: val } };
                              });
                            }}
                            placeholder={doc.doc_type}
                            maxLength={100}
                            disabled={anyPrecedenceBusy}
                          />
                        ) : (
                          <span>{doc.doc_category || <span className="dim">{doc.doc_type}</span>}</span>
                        )}
                      </td>
                      <td>
                        {writable ? (
                          <input
                            type="number"
                            min={0}
                            step={1}
                            className="inline-input inline-rank"
                            aria-label={`Precedence rank for ${doc.number}`}
                            value={edit.precedenceRank}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDocNotices((prev) => ({ ...prev, [doc.id]: '' }));
                              setDocEdits((prev) => {
                                const cur = prev[doc.id] ?? {
                                  docCategory: doc.doc_category ?? '',
                                  precedenceRank: doc.precedence_rank === null ? '' : String(doc.precedence_rank),
                                };
                                return { ...prev, [doc.id]: { ...cur, precedenceRank: val } };
                              });
                            }}
                            placeholder="From cat."
                            disabled={anyPrecedenceBusy}
                          />
                        ) : (
                          <span className="num">{doc.precedence_rank ?? <span className="dim">From category</span>}</span>
                        )}
                      </td>
                      {writable && (
                        <td className="nowrap">
                          <button
                            type="button"
                            className="btn main"
                            style={{ padding: '5px 12px', minHeight: 32, fontSize: '0.85rem' }}
                            disabled={anyPrecedenceBusy}
                            onClick={() => handleSaveDoc(doc)}
                          >
                            {isSaving ? 'Saving…' : 'Save'}
                          </button>
                          {err && <div className="alert" role="alert" style={{ marginTop: 6, fontSize: '0.82rem' }}>{err}</div>}
                          {notice && !err && <div className="fine" role="status" style={{ marginTop: 4, color: 'var(--good)' }}>{notice}</div>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" id="conflicts" aria-labelledby="conflicts-heading">
        <div className="panel-head">
          <h2 id="conflicts-heading">Conflict and traceability assessments</h2>
          {writable && (
            <button type="button" className="btn plain" disabled={anyPrecedenceBusy} onClick={handleManualScan}>
              {scanning ? 'Scanning…' : 'Scan approved documents'}
            </button>
          )}
        </div>

        {scanError && <p className="alert" role="alert" style={{ marginBottom: 10 }}>{scanError}</p>}
        {scanNotice && !scanError && <p className="note good" role="status" style={{ marginBottom: 10 }}>{scanNotice}</p>}

        <div className="chips" role="group" aria-label="Filter conflicts by status">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.key;
            const count = countFor(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                className={`chip ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => setFilter(opt.key)}
              >
                {opt.label}
                {count > 0 && <span className="tab-count">{count}</span>}
              </button>
            );
          })}
        </div>

        {visibleConflicts.length === 0 ? (
          <p className="muted">
            {conflicts.length === 0
              ? 'No cross-document conflicts detected yet. Ensure current revisions are approved with uploaded reference copies, then scan.'
              : 'No conflicts match this filter.'}
          </p>
        ) : (
          visibleConflicts.map((conflict) => (
            <ConflictCard
              key={conflict.id}
              conflict={conflict}
              editableCrs={editableCrs}
              writable={writable}
              onUpdated={handleConflictUpdated}
            />
          ))
        )}
      </section>
    </>
  );
}

function ConflictCard({
  conflict,
  editableCrs,
  writable,
  onUpdated,
}: {
  conflict: ConflictRow;
  editableCrs: EditableCrsOption[];
  writable: boolean;
  onUpdated: (updated: ConflictRow) => Promise<string | null>;
}) {
  const [mode, setMode] = useState<'none' | 'modify' | 'reject'>('none');
  const [targetCrsId, setTargetCrsId] = useState<string>('');
  const [targetCrsField, setTargetCrsField] = useState<string>('conflict_resolution');
  const [modifyValue, setModifyValue] = useState<string>(conflict.resolved_value ?? '');
  const [note, setNote] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isSuperseded = conflict.precedence_status === 'superseded';
  const isAmbiguous = conflict.precedence_status === 'ambiguous_equal_rank';
  const isResolved = conflict.status !== 'pending';
  const winnerSide = conflict.winning_doc_id === conflict.side_a.document_id
    ? conflict.side_a
    : conflict.winning_doc_id === conflict.side_b.document_id
      ? conflict.side_b
      : null;

  const statusTone =
    conflict.status === 'accepted' || conflict.status === 'modified'
      ? 'good'
      : conflict.status === 'rejected'
        ? 'off'
        : 'warn';

  async function submitDecision(decision: 'accept' | 'modify' | 'reject') {
    setError('');
    let resolutionNote = note.trim();
    let resolvedValue: string | undefined;

    if (decision === 'accept') {
      if (!resolutionNote) {
        if (winnerSide) {
          resolutionNote = `Accepted higher-precedence requirement from ${winnerSide.document_number} (rank ${winnerSide.precedence_rank}).`;
        } else {
          setError('Enter a resolution note before accepting an ambiguous equal-rank conflict.');
          return;
        }
      }
      if (winnerSide) {
        resolvedValue = summarizeSide(winnerSide, conflict.unit);
      }
    } else if (decision === 'modify') {
      const val = modifyValue.trim();
      if (!val) {
        setError('Enter the final resolved value or text.');
        return;
      }
      resolvedValue = val;
      if (!resolutionNote) {
        resolutionNote = 'Modified via human conflict assessment.';
      }
    } else {
      if (resolutionNote.length < 3) {
        setError('A resolution note (at least 3 characters) is required to reject a conflict.');
        return;
      }
    }

    setSubmitting(true);
    const payload: Record<string, unknown> = {
      decision,
      resolutionNote,
    };
    if (resolvedValue !== undefined) payload.resolvedValue = resolvedValue;
    if (targetCrsId) {
      payload.targetCrsId = Number(targetCrsId);
      payload.targetCrsField = targetCrsField;
    }

    const res = await apiJson<ConflictRow>(`/api/conflicts/${conflict.id}/assess`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      setSubmitting(false);
      setError(res.error);
      return;
    }
    await onUpdated(res.data);
    setSubmitting(false);
    setMode('none');
    setNote('');
  }

  return (
    <article
      className={`conflict-card ${
        conflict.status === 'rejected'
          ? 'is-rejected'
          : isResolved
            ? 'is-resolved'
            : isAmbiguous
              ? 'is-ambiguous'
              : 'is-superseded'
      }`}
      aria-busy={submitting}
    >
      <div className="conflict-head">
        <span className="tag info">{conflict.unit}</span>
        {isSuperseded ? (
          <span className="tag pill info">
            Superseded — {conflict.winning_doc_number ?? 'Higher rank'} wins by rank
          </span>
        ) : (
          <span className="tag pill warn">
            Ambiguous (equal rank) — human resolution required
          </span>
        )}
        <span className={`tag pill ${statusTone}`}>{conflict.status}</span>
        <span className="fine" style={{ marginLeft: 'auto' }}>#{conflict.id}</span>
      </div>

      <div className="conflict-grid">
        {([conflict.side_a, conflict.side_b] as const).map((side) => {
          const isWinner = conflict.winning_doc_id !== null && side.document_id === conflict.winning_doc_id;
          const isLoser = conflict.superseded_doc_id !== null && side.document_id === conflict.superseded_doc_id;
          return (
            <div
              key={`${conflict.id}-${side.document_id}-${side.chunk_id ?? 'x'}`}
              className={`conflict-side ${isWinner ? 'is-winner' : isLoser ? 'is-superseded' : ''}`}
            >
              <div className="conflict-side-head">
                <strong>{side.document_number} Rev {side.rev}</strong>
                {side.doc_category && <span className="tag">{side.doc_category}</span>}
                <span className="tag off num">
                  {side.precedence_rank === null ? 'Unranked' : `Rank ${side.precedence_rank}`}
                </span>
                {isWinner && <span className="tag good">Higher precedence</span>}
                {isLoser && <span className="tag off">Superseded</span>}
              </div>
              <div className="conflict-cite">
                {side.clause && <span>Clause: <strong>{side.clause}</strong></span>}
                {side.requirement_id && <span>Req ID: <strong>{side.requirement_id}</strong></span>}
                {side.page !== null && <span>Page: <strong>{side.page}</strong></span>}
                <span>Values: <strong>{Array.isArray(side.values) ? side.values.join(', ') : ''} {conflict.unit}</strong></span>
              </div>
              <p className="pre" style={{ margin: 0, fontSize: '0.92rem' }}>{side.excerpt}</p>
            </div>
          );
        })}
      </div>

      {isResolved && (
        <div
          className={conflict.status === 'rejected' ? 'note muted-note' : 'note good'}
          style={{ marginBottom: writable ? 10 : 0 }}
        >
          <strong className={`decision ${conflict.status}`} style={{ textTransform: 'capitalize' }}>
            {conflict.status}
          </strong>
          {conflict.decided_by_name ? ` by ${conflict.decided_by_name}` : ''}
          {conflict.decided_at ? `, ${fmtWhen(conflict.decided_at)}` : ''}
          {conflict.resolved_value && (
            <div style={{ marginTop: 4 }}>
              Resolved value: <strong>{conflict.resolved_value}</strong>
            </div>
          )}
          {conflict.resolution_note && (
            <div style={{ marginTop: 2 }}>{conflict.resolution_note}</div>
          )}
          {conflict.target_crs_id !== null && (
            <div className="fine" style={{ marginTop: 4 }}>
              Linked CRS #{conflict.target_crs_id}
              {conflict.target_crs_field ? ` (${conflict.target_crs_field})` : ''}
            </div>
          )}
        </div>
      )}

      {writable && (
        <div className="conflict-actions">
          {editableCrs.length > 0 && (
            <div className="row">
              <label>
                Target CRS (optional)
                <select value={targetCrsId} onChange={(e) => setTargetCrsId(e.target.value)} disabled={submitting}>
                  <option value="">None (assessment only)</option>
                  {editableCrs.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.number} Rev {s.rev} v{s.version} ({s.status.toLowerCase()})
                    </option>
                  ))}
                </select>
              </label>
              {targetCrsId && (
                <label>
                  Target CRS field
                  <select value={targetCrsField} onChange={(e) => setTargetCrsField(e.target.value)} disabled={submitting}>
                    {CRS_FIELDS.map((f) => (
                      <option key={f.value} value={f.value}>{f.label}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {mode === 'none' && (
            <div className="conflict-btns">
              {isAmbiguous && (
                <input
                  type="text"
                  className="inline-input"
                  style={{ flex: '1 1 240px' }}
                  placeholder="Resolution note (required to accept equal-rank conflict)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={submitting}
                />
              )}
              <button type="button" className="btn main" disabled={submitting} onClick={() => submitDecision('accept')}>
                {submitting ? 'Submitting…' : 'Accept'}
              </button>
              <button
                type="button"
                className="btn plain"
                disabled={submitting}
                onClick={() => {
                  setError('');
                  setModifyValue(conflict.resolved_value ?? (winnerSide ? summarizeSide(winnerSide, conflict.unit) : ''));
                  setMode('modify');
                }}
              >
                Modify
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={submitting}
                onClick={() => {
                  setError('');
                  setMode('reject');
                }}
              >
                Reject
              </button>
            </div>
          )}

          {mode === 'modify' && (
            <div className="form">
              <label>
                Resolved value / text
                <input
                  type="text"
                  value={modifyValue}
                  onChange={(e) => setModifyValue(e.target.value)}
                  placeholder="Enter final resolved requirement value"
                  maxLength={500}
                  disabled={submitting}
                />
              </label>
              <label>
                Resolution note (optional)
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Rationale for the modified value"
                  maxLength={2000}
                  disabled={submitting}
                />
              </label>
              <div className="conflict-btns">
                <button type="button" className="btn main" disabled={submitting} onClick={() => submitDecision('modify')}>
                  {submitting ? 'Saving…' : 'Save modified'}
                </button>
                <button type="button" className="btn plain" disabled={submitting} onClick={() => { setMode('none'); setNote(''); setError(''); }}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {mode === 'reject' && (
            <div className="form">
              <label>
                Resolution note (required)
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Why this conflict is dismissed"
                  maxLength={2000}
                  disabled={submitting}
                />
              </label>
              <div className="conflict-btns">
                <button type="button" className="btn danger" disabled={submitting} onClick={() => submitDecision('reject')}>
                  {submitting ? 'Rejecting…' : 'Confirm reject'}
                </button>
                <button type="button" className="btn plain" disabled={submitting} onClick={() => { setMode('none'); setNote(''); setError(''); }}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {error && <p className="alert" role="alert">{error}</p>}
        </div>
      )}
    </article>
  );
}
