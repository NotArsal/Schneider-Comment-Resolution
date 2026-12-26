'use client';
import { useState, type DragEvent, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export type MappableFieldKey =
  | 'rowKey'
  | 'externalId'
  | 'commentText'
  | 'responseText'
  | 'status'
  | 'discipline'
  | 'documentNumber'
  | 'revision'
  | 'location'
  | 'severity'
  | 'priority'
  | 'packageSystem'
  | 'commentType'
  | 'dueDate'
  | 'governingRef'
  | 'disposition'
  | 'responsible';

const PLATFORM_FIELDS: { key: MappableFieldKey; label: string; required?: boolean; readOnlyKey?: boolean }[] = [
  { key: 'commentText', label: 'Comment text', required: true },
  { key: 'externalId', label: 'External / Comment ID' },
  { key: 'rowKey', label: 'Row match key (in-place update)', readOnlyKey: true },
  { key: 'responseText', label: 'Response text' },
  { key: 'status', label: 'Status' },
  { key: 'disposition', label: 'Disposition' },
  { key: 'documentNumber', label: 'Document number' },
  { key: 'revision', label: 'Revision' },
  { key: 'discipline', label: 'Discipline' },
  { key: 'location', label: 'Location / Clause ref' },
  { key: 'severity', label: 'Severity' },
  { key: 'priority', label: 'Priority' },
  { key: 'packageSystem', label: 'Package / System' },
  { key: 'commentType', label: 'Comment type' },
  { key: 'dueDate', label: 'Due date' },
  { key: 'governingRef', label: 'Governing reference' },
  { key: 'responsible', label: 'Responsible owner' },
];

export type ColumnMapData = Partial<Record<MappableFieldKey, string | number>>;

export type RevisionConfigData = {
  sheetName: string;
  startRow?: number;
  dateColumn?: string | number;
  revisionColumn?: string | number;
  summaryColumn?: string | number;
  authorColumn?: string | number;
};

export type ResolvedColumnInfo = {
  index: number;
  letter: string;
  header: string;
  parts: string[];
};

export type SheetInspectionInfo = {
  name: string;
  index: number;
  state: string;
  protected: boolean;
  rowCount: number;
  columnCount: number;
  headerRowStart: number;
  headerRowEnd: number;
  dataStartRow: number;
  columns: ResolvedColumnInfo[];
  merges: string[];
  formulaCount: number;
  formulas: { address: string; row: number; column: number; formula: string }[];
  sampleRows: { rowNumber: number; values: Record<string, string | number | boolean | null> }[];
};

export type WorkbookInspectionInfo = {
  sheetCount: number;
  hasProtectedSheets: boolean;
  protectedSheets: string[];
  warnings: string[];
  sheets: SheetInspectionInfo[];
};

export type SavedMappingRow = {
  id: number;
  project_id: number;
  name: string;
  customer_name: string;
  sheet_name: string;
  header_row_start: number;
  header_row_end: number;
  data_start_row: number;
  column_map_json: ColumnMapData;
  revision_sheet_config_json: RevisionConfigData | null;
  template_file_name: string;
  template_size: number;
  updated_at: string;
  updated_by_name: string | null;
};

export type RevisionOption = {
  id: number;
  name: string;
};

type ParsedRange = { top: number; left: number; bottom: number; right: number };

function colLetterToIndex(letter: string): number {
  const clean = letter.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(clean)) return 0;
  let col = 0;
  for (let i = 0; i < clean.length; i++) col = col * 26 + (clean.charCodeAt(i) - 64);
  return col;
}

function parseA1Range(range: string): ParsedRange | null {
  const m = range.match(/^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i);
  if (!m) return null;
  const c1 = colLetterToIndex(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colLetterToIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  if (!c1 || !r1 || !c2 || !r2) return null;
  return { top: Math.min(r1, r2), left: Math.min(c1, c2), bottom: Math.max(r1, r2), right: Math.max(c1, c2) };
}

function sanitizeDownloadName(raw: string, fallback: string): string {
  const clean = raw.replace(/[\\/\x00-\x1f\x7f]/g, '-').trim();
  return clean || fallback;
}

function extractFilenameFromHeader(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8?.[1]) {
    try {
      return sanitizeDownloadName(decodeURIComponent(utf8[1].trim()), fallback);
    } catch {
      return fallback;
    }
  }
  const plain = disposition.match(/filename="([^"]+)"|filename=([^;]+)/i);
  const raw = (plain?.[1] ?? plain?.[2] ?? '').trim();
  return sanitizeDownloadName(raw, fallback);
}

const fmtWhen = (iso: string) => (iso ? iso.slice(0, 16).replace('T', ' ') : '');

export function ExcelMapperPanel({
  projectId,
  initialMappings,
  revisions,
  disciplines,
  canManage,
  canImport,
  closed,
}: {
  projectId: number;
  initialMappings: SavedMappingRow[];
  revisions: RevisionOption[];
  disciplines: readonly string[];
  canManage: boolean;
  canImport: boolean;
  closed: boolean;
}) {
  const router = useRouter();
  const writable = canManage && !closed;
  const importAllowed = canImport && !closed;

  const [mappings, setMappings] = useState<SavedMappingRow[]>(initialMappings);
  const [activeMappingId, setActiveMappingId] = useState<number | null>(null);

  // Upload & inspection state
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState('');
  const [inspection, setInspection] = useState<WorkbookInspectionInfo | null>(null);

  // Mapping configuration state (zero hardcoded sheet/column defaults)
  const [mappingName, setMappingName] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [headerRowStart, setHeaderRowStart] = useState(1);
  const [headerRowEnd, setHeaderRowEnd] = useState(1);
  const [dataStartRow, setDataStartRow] = useState(2);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});

  // Revision sheet config
  const [revEnabled, setRevEnabled] = useState(false);
  const [revSheetName, setRevSheetName] = useState('');
  const [revStartRow, setRevStartRow] = useState('');
  const [revDateCol, setRevDateCol] = useState('');
  const [revLabelCol, setRevLabelCol] = useState('');
  const [revSummaryCol, setRevSummaryCol] = useState('');
  const [revAuthorCol, setRevAuthorCol] = useState('');

  // Save/delete state
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');

  // Import state
  const [importFile, setImportFile] = useState<File | null>(null);
  const [defaultRevisionId, setDefaultRevisionId] = useState('');
  const [defaultDiscipline, setDefaultDiscipline] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState<{
    imported: number;
    skipped: { rowNumber: number; reason: string }[];
    warnings: string[];
  } | null>(null);

  // Export state
  const [exportRevisionId, setExportRevisionId] = useState('');
  const [exportRevLabel, setExportRevLabel] = useState('');
  const [exportSummary, setExportSummary] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [exportNotice, setExportNotice] = useState('');

  const anyBusy = inspecting || saving || deletingId !== null || importing || exporting;
  const activeSheet = inspection?.sheets.find((s) => s.name === sheetName) ?? null;
  const activeSaved = mappings.find((m) => m.id === activeMappingId) ?? null;

  // Compute merged-header and formula column sets for badges & inline warnings.
  const parsedMerges = (activeSheet?.merges ?? []).map(parseA1Range).filter((x): x is ParsedRange => x !== null);
  const isMergedHeaderCol = (colIndex: number) =>
    parsedMerges.some(
      (m) => m.left <= colIndex && m.right >= colIndex && m.top <= headerRowEnd && m.bottom >= headerRowStart,
    );
  const formulaCols = new Set(
    (activeSheet?.formulas ?? []).filter((f) => f.row >= dataStartRow).map((f) => f.column),
  );

  // Filter sample preview rows cleanly when dataStartRow changes.
  const previewRows = (activeSheet?.sampleRows ?? []).filter((r) => r.rowNumber >= dataStartRow).slice(0, 5);
  const previewStale =
    activeSheet !== null &&
    (headerRowStart !== activeSheet.headerRowStart ||
      headerRowEnd !== activeSheet.headerRowEnd ||
      dataStartRow < activeSheet.dataStartRow);

  // Build inline validation warnings for column mappings.
  const mapperWarnings: string[] = [];
  if (!columnMap.commentText?.trim()) {
    mapperWarnings.push('Required: map "Comment text" to an Excel column before saving or importing.');
  }
  const usedByCol = new Map<string, string[]>();
  for (const field of PLATFORM_FIELDS) {
    const val = columnMap[field.key]?.trim();
    if (!val) continue;
    const norm = val.toUpperCase();
    const colObj = activeSheet
      ? activeSheet.columns.find(
          (c) =>
            c.letter.toUpperCase() === norm ||
            c.header.toLowerCase() === val.toLowerCase() ||
            String(c.index) === val,
        )
      : undefined;
    const canonKey = colObj ? colObj.letter.toUpperCase() : norm;
    const list = usedByCol.get(canonKey);
    if (list) list.push(field.key);
    else usedByCol.set(canonKey, [field.key]);

    if (!field.readOnlyKey && colObj && formulaCols.has(colObj.index)) {
      mapperWarnings.push(
        `Warning: "${field.label}" is mapped to column ${colObj.letter} ("${colObj.header}"), which contains formula cells. Export will skip overwriting formulas.`,
      );
    }
  }
  for (const [col, keys] of usedByCol.entries()) {
    // Allow rowKey to intentionally share externalId.
    const uniqueNonKeyPair = keys.filter((k) => !(k === 'rowKey' && keys.includes('externalId')));
    if (uniqueNonKeyPair.length > 1) {
      const names = uniqueNonKeyPair.map((k) => PLATFORM_FIELDS.find((f) => f.key === k)?.label ?? k).join(', ');
      mapperWarnings.push(`Duplicate mapping: "${col}" is assigned to multiple fields (${names}).`);
    }
  }

  function applySheetDefaults(sheet: SheetInspectionInfo) {
    setSheetName(sheet.name);
    setHeaderRowStart(sheet.headerRowStart);
    setHeaderRowEnd(sheet.headerRowEnd);
    setDataStartRow(sheet.dataStartRow);
  }

  async function runInspect(targetFile: File) {
    setInspectError('');
    setSaveError('');
    setSaveNotice('');
    setInspecting(true);
    const body = new FormData();
    body.set('file', targetFile);
    try {
      const res = await fetch(`/api/projects/${projectId}/excel/inspect`, { method: 'POST', body });
      const data = (await res.json().catch(() => null)) as (WorkbookInspectionInfo & { error?: string }) | null;
      setInspecting(false);
      if (!res.ok || !data) {
        setInspection(null);
        setInspectError(data?.error ?? `Could not inspect workbook (${res.status}).`);
        return;
      }
      setInspection(data);
      const keepExisting = data.sheets.find((s) => s.name === sheetName);
      if (keepExisting) {
        applySheetDefaults(keepExisting);
      } else if (data.sheets[0]) {
        applySheetDefaults(data.sheets[0]);
      }
      if (!mappingName.trim()) {
        setMappingName(targetFile.name.replace(/\.[^.]+$/, ''));
      }
    } catch {
      setInspecting(false);
      setInspection(null);
      setInspectError('The server could not be reached. Check your connection and try again.');
    }
  }

  function handleFileSelected(picked: File | null) {
    setFile(picked);
    setInspection(null);
    setInspectError('');
    setImportResult(null);
    setImportError('');
    if (picked) void runInspect(picked);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (anyBusy) return;
    const dropped = e.dataTransfer.files?.[0] ?? null;
    if (dropped) handleFileSelected(dropped);
  }

  function loadSavedMapping(m: SavedMappingRow) {
    setActiveMappingId(m.id);
    setMappingName(m.name);
    setCustomerName(m.customer_name);
    setSheetName(m.sheet_name);
    setHeaderRowStart(m.header_row_start);
    setHeaderRowEnd(m.header_row_end);
    setDataStartRow(m.data_start_row);
    const nextMap: Record<string, string> = {};
    for (const [k, v] of Object.entries(m.column_map_json ?? {})) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        nextMap[k] = String(v);
      }
    }
    setColumnMap(nextMap);
    const rc = m.revision_sheet_config_json;
    if (rc && rc.sheetName) {
      setRevEnabled(true);
      setRevSheetName(rc.sheetName);
      setRevStartRow(rc.startRow ? String(rc.startRow) : '');
      setRevDateCol(rc.dateColumn !== undefined ? String(rc.dateColumn) : '');
      setRevLabelCol(rc.revisionColumn !== undefined ? String(rc.revisionColumn) : '');
      setRevSummaryCol(rc.summaryColumn !== undefined ? String(rc.summaryColumn) : '');
      setRevAuthorCol(rc.authorColumn !== undefined ? String(rc.authorColumn) : '');
    } else {
      setRevEnabled(false);
      setRevSheetName('');
      setRevStartRow('');
      setRevDateCol('');
      setRevLabelCol('');
      setRevSummaryCol('');
      setRevAuthorCol('');
    }
    setSaveError('');
    setSaveNotice(`Loaded mapping "${m.name}".`);
    setImportError('');
    setImportResult(null);
    setExportError('');
    setExportNotice('');
  }

  function resetNewMapping() {
    setActiveMappingId(null);
    setMappingName('');
    setCustomerName('');
    setColumnMap({});
    setRevEnabled(false);
    setRevSheetName('');
    setRevStartRow('');
    setRevDateCol('');
    setRevLabelCol('');
    setRevSummaryCol('');
    setRevAuthorCol('');
    setSaveError('');
    setSaveNotice('');
    setImportResult(null);
    setImportError('');
    setExportError('');
    setExportNotice('');
  }

  async function refreshMappingsList() {
    const res = await fetch(`/api/projects/${projectId}/template-mappings`);
    if (res.ok) {
      const rows = (await res.json()) as SavedMappingRow[];
      setMappings(rows);
    }
  }

  function buildPayloadObjects() {
    const cleanedMap: Record<string, string> = {};
    for (const [k, v] of Object.entries(columnMap)) {
      if (v.trim()) cleanedMap[k] = v.trim();
    }
    const revCfg: RevisionConfigData | null =
      revEnabled && revSheetName.trim()
        ? {
            sheetName: revSheetName.trim(),
            ...(revStartRow.trim() ? { startRow: Number(revStartRow.trim()) } : {}),
            ...(revDateCol.trim() ? { dateColumn: revDateCol.trim() } : {}),
            ...(revLabelCol.trim() ? { revisionColumn: revLabelCol.trim() } : {}),
            ...(revSummaryCol.trim() ? { summaryColumn: revSummaryCol.trim() } : {}),
            ...(revAuthorCol.trim() ? { authorColumn: revAuthorCol.trim() } : {}),
          }
        : null;
    return { cleanedMap, revCfg };
  }

  async function handleSaveMapping(e: FormEvent, asNew: boolean) {
    e.preventDefault();
    setSaveError('');
    setSaveNotice('');

    if (!mappingName.trim()) return setSaveError('Mapping name is required.');
    if (!sheetName.trim()) return setSaveError('Select or enter a target worksheet name.');
    if (headerRowEnd < headerRowStart) return setSaveError('Header end row must be greater than or equal to header start row.');
    if (dataStartRow <= headerRowEnd) return setSaveError('Data start row must be after header end row.');
    if (!columnMap.commentText?.trim()) return setSaveError('Map "Comment text" before saving.');
    if (revEnabled && !revSheetName.trim()) return setSaveError('Select or enter a revision history worksheet name.');
    if (revEnabled && revStartRow.trim() && (!Number.isInteger(Number(revStartRow.trim())) || Number(revStartRow.trim()) < 1)) {
      return setSaveError('Revision start row must be a positive whole number.');
    }

    const updatingExisting = !asNew && activeMappingId !== null;
    if (!updatingExisting && !file) {
      return setSaveError('Upload and inspect an .xlsx template file before saving a new mapping.');
    }

    const { cleanedMap, revCfg } = buildPayloadObjects();
    setSaving(true);
    try {
      let res: Response;
      if (file || !updatingExisting) {
        const body = new FormData();
        if (file) body.set('file', file);
        body.set('name', mappingName.trim());
        body.set('customerName', customerName.trim());
        body.set('sheetName', sheetName.trim());
        body.set('headerRowStart', String(headerRowStart));
        body.set('headerRowEnd', String(headerRowEnd));
        body.set('dataStartRow', String(dataStartRow));
        body.set('columnMap', JSON.stringify(cleanedMap));
        if (revCfg) body.set('revisionSheetConfig', JSON.stringify(revCfg));
        else if (updatingExisting) body.set('revisionSheetConfig', '');
        res = await fetch(
          updatingExisting ? `/api/template-mappings/${activeMappingId}` : `/api/projects/${projectId}/template-mappings`,
          { method: 'POST', body },
        );
      } else {
        res = await fetch(`/api/template-mappings/${activeMappingId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: mappingName.trim(),
            customerName: customerName.trim(),
            sheetName: sheetName.trim(),
            headerRowStart,
            headerRowEnd,
            dataStartRow,
            columnMap: cleanedMap,
            revisionSheetConfig: revCfg,
          }),
        });
      }

      const data = (await res.json().catch(() => null)) as (SavedMappingRow & { error?: string }) | null;
      setSaving(false);
      if (!res.ok || !data) {
        setSaveError(data?.error ?? `Could not save mapping (${res.status}).`);
        return;
      }
      setActiveMappingId(data.id);
      await refreshMappingsList();
      setSaveNotice(updatingExisting ? `Updated mapping "${data.name}".` : `Saved mapping "${data.name}".`);
      router.refresh();
    } catch {
      setSaving(false);
      setSaveError('The server could not be reached. Check your connection and try again.');
    }
  }

  async function handleDeleteMapping(m: SavedMappingRow) {
    setSaveError('');
    setSaveNotice('');
    setDeletingId(m.id);
    try {
      const res = await fetch(`/api/template-mappings/${m.id}/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      setDeletingId(null);
      if (!res.ok) {
        setSaveError(data?.error ?? `Could not delete mapping (${res.status}).`);
        return;
      }
      if (activeMappingId === m.id) resetNewMapping();
      await refreshMappingsList();
      setSaveNotice(`Deleted mapping "${m.name}".`);
      router.refresh();
    } catch {
      setDeletingId(null);
      setSaveError('The server could not be reached. Check your connection and try again.');
    }
  }

  async function handleImportComments() {
    setImportError('');
    setImportResult(null);
    if (!activeMappingId) return setImportError('Save or load a template mapping first.');
    const sourceFile = importFile ?? file;
    if (!sourceFile) return setImportError('Choose an .xlsx file to import comments from.');

    const body = new FormData();
    body.set('file', sourceFile);
    if (defaultRevisionId) body.set('defaultRevisionId', defaultRevisionId);
    if (defaultDiscipline) body.set('defaultDiscipline', defaultDiscipline);

    setImporting(true);
    try {
      const res = await fetch(`/api/template-mappings/${activeMappingId}/import`, { method: 'POST', body });
      const data = (await res.json().catch(() => null)) as {
        imported?: number;
        skipped?: { rowNumber: number; reason: string }[];
        warnings?: string[];
        error?: string;
      } | null;
      setImporting(false);
      if (!res.ok || !data) {
        setImportError(data?.error ?? `Import failed (${res.status}).`);
        return;
      }
      setImportResult({
        imported: data.imported ?? 0,
        skipped: data.skipped ?? [],
        warnings: data.warnings ?? [],
      });
      router.refresh();
    } catch {
      setImporting(false);
      setImportError('The server could not be reached. Check your connection and try again.');
    }
  }

  async function handleExportRoundTrip() {
    setExportError('');
    setExportNotice('');
    if (!activeMappingId) return setExportError('Save or load a template mapping first.');

    const qs = new URLSearchParams();
    if (exportRevisionId) qs.set('revisionId', exportRevisionId);
    if (exportRevLabel.trim()) qs.set('revisionLabel', exportRevLabel.trim());
    if (exportSummary.trim()) qs.set('summary', exportSummary.trim());

    setExporting(true);
    try {
      const res = await fetch(`/api/template-mappings/${activeMappingId}/export${qs.toString() ? `?${qs.toString()}` : ''}`);
      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!res.ok || contentType.includes('application/json') || contentType.includes('text/html') || contentType.includes('text/plain')) {
        const rawText = await res.text().catch(() => '');
        let message = '';
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText) as { error?: unknown };
            if (typeof parsed?.error === 'string') message = parsed.error;
          } catch {
            if (!contentType.includes('text/html')) message = rawText.trim().slice(0, 300);
          }
        }
        setExporting(false);
        setExportError(message || `Export failed (${res.status}). No file was downloaded.`);
        return;
      }
      const blob = await res.blob();
      if (blob.size < 4) {
        setExporting(false);
        setExportError('The server returned an empty or truncated workbook. No file was downloaded.');
        return;
      }
      const magic = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
      const isZip = magic[0] === 0x50 && magic[1] === 0x4b;
      if (!isZip) {
        setExporting(false);
        setExportError('The server did not return a valid .xlsx workbook. No file was downloaded.');
        return;
      }
      const base = (activeSaved?.template_file_name ?? 'template.xlsx').replace(/\.[^.]+$/, '');
      const suffix = exportRevLabel.trim() ? `-${exportRevLabel.trim().replace(/[^A-Za-z0-9._-]+/g, '-')}` : '-roundtrip';
      const fileName = extractFilenameFromHeader(res.headers.get('content-disposition'), `${base}${suffix}.xlsx`);

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      setExporting(false);
      setExportNotice(`Downloaded ${fileName}.`);
    } catch {
      setExporting(false);
      setExportError('The server could not be reached. Check your connection and try again.');
    }
  }

  const sheetColumnOptions = activeSheet?.columns ?? [];

  return (
    <>
      <section className="panel" aria-labelledby="saved-mappings-heading">
        <div className="panel-head">
          <h2 id="saved-mappings-heading">Saved template mappings</h2>
          {activeMappingId !== null && (
            <button type="button" className="btn plain" disabled={anyBusy} onClick={resetNewMapping}>
              New mapping
            </button>
          )}
        </div>
        {mappings.length === 0 ? (
          <p className="muted">No reusable Excel template mappings saved for this project yet.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Customer</th>
                  <th>Sheet &amp; rows</th>
                  <th>Template file</th>
                  <th>Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {mappings.map((m) => {
                  const isActive = activeMappingId === m.id;
                  return (
                    <tr key={m.id} style={isActive ? { background: '#eef7f0' } : undefined}>
                      <td><strong>{m.name}</strong>{isActive && <span className="tag good" style={{ marginLeft: 6 }}>Loaded</span>}</td>
                      <td>{m.customer_name || <span className="dim">–</span>}</td>
                      <td className="muted">
                        {m.sheet_name} (hdr {m.header_row_start}–{m.header_row_end}, data {m.data_start_row}+)
                      </td>
                      <td className="muted">{m.template_file_name}</td>
                      <td className="muted nowrap">{m.updated_by_name ? `${m.updated_by_name}, ` : ''}{fmtWhen(m.updated_at)}</td>
                      <td className="nowrap">
                        <div className="conflict-btns" style={{ justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn plain"
                            style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.82rem' }}
                            disabled={anyBusy}
                            onClick={() => loadSavedMapping(m)}
                          >
                            Load
                          </button>
                          {writable && (
                            <button
                              type="button"
                              className="btn danger"
                              style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.82rem' }}
                              disabled={anyBusy}
                              onClick={() => handleDeleteMapping(m)}
                            >
                              {deletingId === m.id ? 'Deleting…' : 'Delete'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="upload-inspect-heading">
        <div className="panel-head">
          <h2 id="upload-inspect-heading">1. Upload and inspect template (.xlsx)</h2>
          {file && (
            <button type="button" className="btn plain" disabled={anyBusy} onClick={() => void runInspect(file)}>
              {inspecting ? 'Inspecting…' : 'Re-inspect file'}
            </button>
          )}
        </div>

        <div
          className={`dropzone ${dragging ? 'is-drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); if (!anyBusy) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <p className="muted" style={{ margin: 0 }}>
            Drop an unencrypted, macro-free <strong>.xlsx</strong> template here or select a file (up to 10 MB).
          </p>
          <input
            type="file"
            aria-label="Upload Excel template"
            accept=".xlsx"
            disabled={anyBusy}
            onChange={(e) => {
              const picked = e.target.files?.[0] ?? null;
              e.currentTarget.value = '';
              handleFileSelected(picked);
            }}
          />
          {file && <span className="fine">Selected: <strong>{file.name}</strong> ({Math.max(1, Math.round(file.size / 1024))} KB)</span>}
        </div>

        {inspecting && <p className="muted" role="status" style={{ marginTop: 10 }}>Inspecting workbook structure…</p>}
        {inspectError && <p className="alert" role="alert" style={{ marginTop: 10 }}>{inspectError}</p>}

        {inspection?.hasProtectedSheets && (
          <div className="note warn" role="status" style={{ marginTop: 10 }}>
            <strong>Worksheet protection detected:</strong> {inspection.protectedSheets.join(', ')}.
            {inspection.warnings.map((w) => <div key={w}>{w}</div>)}
          </div>
        )}
        {inspection && !inspection.hasProtectedSheets && inspection.warnings.length > 0 && (
          <div className="note warn" role="status" style={{ marginTop: 10 }}>
            {inspection.warnings.map((w) => <div key={w}>{w}</div>)}
          </div>
        )}
      </section>

      {(inspection || activeMappingId !== null) && (
        <section className="panel" aria-labelledby="sheet-config-heading">
          <div className="panel-head">
            <h2 id="sheet-config-heading">2. Sheet and header configuration</h2>
            {activeSheet && (
              <span className="fine">
                {activeSheet.rowCount} row{activeSheet.rowCount === 1 ? '' : 's'}, {activeSheet.columnCount} col{activeSheet.columnCount === 1 ? '' : 's'}, {activeSheet.formulaCount} formula{activeSheet.formulaCount === 1 ? '' : 's'}
              </span>
            )}
          </div>

          <div className="row" style={{ marginBottom: 12 }}>
            <label>
              Target worksheet
              {inspection ? (
                <select
                  value={sheetName}
                  disabled={anyBusy}
                  onChange={(e) => {
                    const next = inspection.sheets.find((s) => s.name === e.target.value);
                    if (next) applySheetDefaults(next);
                    else setSheetName(e.target.value);
                  }}
                >
                  {inspection.sheets.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name}{s.protected ? ' (protected)' : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <input type="text" value={sheetName} disabled={anyBusy} onChange={(e) => setSheetName(e.target.value)} />
              )}
            </label>
            <label>
              Header start row
              <input type="number" min={1} value={headerRowStart} disabled={anyBusy} onChange={(e) => setHeaderRowStart(Math.max(1, Number(e.target.value) || 1))} />
            </label>
            <label>
              Header end row
              <input type="number" min={1} value={headerRowEnd} disabled={anyBusy} onChange={(e) => setHeaderRowEnd(Math.max(1, Number(e.target.value) || 1))} />
            </label>
            <label>
              Data start row
              <input type="number" min={2} value={dataStartRow} disabled={anyBusy} onChange={(e) => setDataStartRow(Math.max(2, Number(e.target.value) || 2))} />
            </label>
          </div>

          {activeSheet && (
            <>
              {previewStale && (
                <p className="note warn" style={{ marginBottom: 10 }}>
                  Header/data row overrides differ from auto-detected defaults (hdr {activeSheet.headerRowStart}–{activeSheet.headerRowEnd}, data {activeSheet.dataStartRow}+). Saved mapping will use your overrides.
                </p>
              )}
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th className="num">Row</th>
                      {activeSheet.columns.map((col) => {
                        const isMerged = isMergedHeaderCol(col.index);
                        const hasFormula = formulaCols.has(col.index);
                        return (
                          <th key={col.letter} className={hasFormula ? 'th-formula' : isMerged ? 'th-merged' : undefined}>
                            <div><span className="fine">{col.letter}:</span> {col.header}</div>
                            {(isMerged || hasFormula) && (
                              <div className="col-badges">
                                {isMerged && <span className="tag info">Merged</span>}
                                {hasFormula && <span className="tag warn">Formula</span>}
                              </div>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.length === 0 ? (
                      <tr>
                        <td colSpan={activeSheet.columns.length + 1} className="muted">
                          No preview rows at or after row {dataStartRow} in the sampled window.
                        </td>
                      </tr>
                    ) : (
                      previewRows.map((row) => (
                        <tr key={row.rowNumber}>
                          <td className="num muted">{row.rowNumber}</td>
                          {activeSheet.columns.map((col) => (
                            <td key={`${row.rowNumber}-${col.letter}`} className="pre">
                              {row.values[col.letter] === null || row.values[col.letter] === undefined
                                ? <span className="dim">–</span>
                                : String(row.values[col.letter])}
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {(inspection || activeMappingId !== null) && (
        <form className="panel form" onSubmit={(e) => handleSaveMapping(e, false)}>
          <div className="panel-head">
            <h2>3. Visual column mapper</h2>
            {activeSaved && <span className="fine">Editing: <strong>{activeSaved.name}</strong></span>}
          </div>

          <div className="row">
            <label>
              Mapping name
              <input type="text" required maxLength={160} value={mappingName} disabled={anyBusy} onChange={(e) => setMappingName(e.target.value)} placeholder="Descriptive template name" />
            </label>
            <label>
              Customer name
              <input type="text" maxLength={160} value={customerName} disabled={anyBusy} onChange={(e) => setCustomerName(e.target.value)} placeholder="Optional customer label" />
            </label>
          </div>

          <div className="mapper-grid">
            {PLATFORM_FIELDS.map((field) => {
              const current = columnMap[field.key] ?? '';
              return (
                <label key={field.key}>
                  <span>
                    {field.label}
                    {field.required && <span style={{ color: 'var(--bad)' }}> *</span>}
                  </span>
                  {sheetColumnOptions.length > 0 ? (
                    <select
                      value={current}
                      disabled={anyBusy}
                      onChange={(e) => setColumnMap((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    >
                      <option value="">— Not mapped —</option>
                      {sheetColumnOptions.map((col) => {
                        const badges = [
                          isMergedHeaderCol(col.index) ? 'Merged' : '',
                          formulaCols.has(col.index) ? 'Formula' : '',
                        ].filter(Boolean).join(', ');
                        return (
                          <option key={col.letter} value={col.letter}>
                            {col.letter}: {col.header}{badges ? ` (${badges})` : ''}
                          </option>
                        );
                      })}
                      {/* Preserve a saved value that isn't in the freshly inspected sheet */}
                      {current && !sheetColumnOptions.some((c) => c.letter === current || c.header === current) && (
                        <option value={current}>{current} (saved)</option>
                      )}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={current}
                      disabled={anyBusy}
                      placeholder="Column letter or header"
                      onChange={(e) => setColumnMap((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    />
                  )}
                </label>
              );
            })}
          </div>

          {mapperWarnings.length > 0 && (
            <div className="note warn" role="status">
              {mapperWarnings.map((w) => <div key={w}>{w}</div>)}
            </div>
          )}

          <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            <label className="check">
              <input type="checkbox" checked={revEnabled} disabled={anyBusy} onChange={(e) => setRevEnabled(e.target.checked)} />
              <span>Append revision-history row on round-trip export</span>
            </label>
            {revEnabled && (
              <div className="row" style={{ marginTop: 10 }}>
                <label>
                  Revision sheet
                  {inspection ? (
                    <select value={revSheetName} disabled={anyBusy} onChange={(e) => setRevSheetName(e.target.value)}>
                      <option value="">Choose sheet</option>
                      {inspection.sheets.map((s) => (
                        <option key={s.name} value={s.name}>{s.name}</option>
                      ))}
                    </select>
                  ) : (
                    <input type="text" value={revSheetName} disabled={anyBusy} onChange={(e) => setRevSheetName(e.target.value)} placeholder="Worksheet name" />
                  )}
                </label>
                <label>
                  First data row
                  <input type="number" min={1} value={revStartRow} disabled={anyBusy} onChange={(e) => setRevStartRow(e.target.value)} placeholder="e.g. 2" />
                </label>
                <label>
                  Date column
                  <input type="text" value={revDateCol} disabled={anyBusy} onChange={(e) => setRevDateCol(e.target.value)} placeholder="Letter or header" />
                </label>
                <label>
                  Revision column
                  <input type="text" value={revLabelCol} disabled={anyBusy} onChange={(e) => setRevLabelCol(e.target.value)} placeholder="Letter or header" />
                </label>
                <label>
                  Summary column
                  <input type="text" value={revSummaryCol} disabled={anyBusy} onChange={(e) => setRevSummaryCol(e.target.value)} placeholder="Letter or header" />
                </label>
                <label>
                  Author column
                  <input type="text" value={revAuthorCol} disabled={anyBusy} onChange={(e) => setRevAuthorCol(e.target.value)} placeholder="Letter or header" />
                </label>
              </div>
            )}
          </div>

          {saveError && <p className="alert" role="alert">{saveError}</p>}
          {saveNotice && !saveError && <p className="note good" role="status">{saveNotice}</p>}

          {writable && (
            <div className="conflict-btns">
              <button type="submit" className="btn main" disabled={anyBusy}>
                {saving ? 'Saving…' : activeMappingId !== null ? 'Update mapping' : 'Save mapping'}
              </button>
              {activeMappingId !== null && file && (
                <button type="button" className="btn plain" disabled={anyBusy} onClick={(e) => void handleSaveMapping(e, true)}>
                  Save as new copy
                </button>
              )}
            </div>
          )}
        </form>
      )}

      {activeMappingId !== null && (
        <section className="panel" aria-labelledby="actions-heading">
          <div className="panel-head">
            <h2 id="actions-heading">4. Import and round-trip export</h2>
            <span className="fine">Using saved mapping: <strong>{activeSaved?.name ?? `#${activeMappingId}`}</strong></span>
          </div>

          <div className="halves">
            {importAllowed && (
              <div className="form">
                <h3>Import comments</h3>
                <label>
                  Incoming workbook (.xlsx){file ? ' — leave empty to reuse uploaded template' : ''}
                  <input type="file" accept=".xlsx" disabled={anyBusy} onChange={(e) => setImportFile(e.target.files?.[0] ?? null)} />
                </label>
                <div className="row">
                  <label>
                    Default revision (optional)
                    <select value={defaultRevisionId} disabled={anyBusy} onChange={(e) => setDefaultRevisionId(e.target.value)}>
                      <option value="">From workbook columns</option>
                      {revisions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </label>
                  <label>
                    Default discipline (optional)
                    <select value={defaultDiscipline} disabled={anyBusy} onChange={(e) => setDefaultDiscipline(e.target.value)}>
                      <option value="">From workbook columns</option>
                      {disciplines.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </label>
                </div>
                <button type="button" className="btn main" disabled={anyBusy} onClick={handleImportComments}>
                  {importing ? 'Importing…' : 'Import comments'}
                </button>
                {importError && <p className="alert" role="alert">{importError}</p>}
                {importResult && (
                  <div className="note good" role="status">
                    Imported <strong>{importResult.imported}</strong> comment{importResult.imported === 1 ? '' : 's'}, skipped <strong>{importResult.skipped.length}</strong>.
                    {importResult.skipped.length > 0 && (
                      <ul className="plain" style={{ marginTop: 6, marginBottom: 0 }}>
                        {importResult.skipped.slice(0, 10).map((s) => (
                          <li key={`${s.rowNumber}-${s.reason}`}>Row {s.rowNumber}: {s.reason}</li>
                        ))}
                        {importResult.skipped.length > 10 && <li>…and {importResult.skipped.length - 10} more</li>}
                      </ul>
                    )}
                    {importResult.warnings.map((w) => <div key={w} className="fine" style={{ marginTop: 4 }}>{w}</div>)}
                  </div>
                )}
              </div>
            )}

            <div className="form">
              <h3>Export round-trip .xlsx</h3>
              <p className="muted" style={{ margin: 0 }}>
                Writes comments and responses back into the original uploaded template while preserving styles, extra sheets, and formulas.
              </p>
              <div className="row">
                <label>
                  Filter by revision (optional)
                  <select value={exportRevisionId} disabled={anyBusy} onChange={(e) => setExportRevisionId(e.target.value)}>
                    <option value="">All revisions in project</option>
                    {revisions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                </label>
                <label>
                  Revision label (optional)
                  <input type="text" maxLength={60} value={exportRevLabel} disabled={anyBusy} onChange={(e) => setExportRevLabel(e.target.value)} placeholder="e.g. Rev B" />
                </label>
              </div>
              <label>
                Revision summary (optional)
                <input type="text" maxLength={300} value={exportSummary} disabled={anyBusy} onChange={(e) => setExportSummary(e.target.value)} placeholder="Export note for revision history row" />
              </label>
              <button type="button" className="btn plain" disabled={anyBusy} onClick={handleExportRoundTrip}>
                {exporting ? 'Exporting…' : 'Export round-trip .xlsx'}
              </button>
              {exportError && <p className="alert" role="alert">{exportError}</p>}
              {exportNotice && !exportError && <p className="note good" role="status">{exportNotice}</p>}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
