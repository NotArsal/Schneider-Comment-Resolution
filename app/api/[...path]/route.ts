// The whole HTTP API in one table. Rules live in lib/; this file only parses requests and shapes replies.
import path from 'node:path';
import { cookies } from 'next/headers';
import { auditExport } from '@/lib/access.ts';
import { assertCanExport, crsAct, generateCrs, getCrs } from '@/lib/crs.ts';
import { SESSION_COOKIE, SESSION_HOURS, changePassword, login, logout, type Ctx } from '@/lib/auth.ts';
import { pool } from '@/lib/db.ts';
import { changeLink, decideAi, requestAi, waitForAi } from '@/lib/ai.ts';
import { act, addEvidence, assertCanUpload, assignMany, createComment, getEvidence, type Filters } from '@/lib/comments.ts';
import { AppError, forbidden, notFound } from '@/lib/errors.ts';
import { crsWorkbook, comparisonCsv, comparisonWorkbook, reportWorkbook } from '@/lib/export.ts';
import { exportCsv, listExports, openExport, type ExportKind } from '@/lib/exports.ts';
import { FILE_TYPES, MAX_BUFFERED, MAX_UPLOAD, evidenceFile, extension, store, type Incoming } from '@/lib/files.ts';
import { decideDisposition, placeHold, releaseHold, setRetention } from '@/lib/governance.ts';
import { retryJob } from '@/lib/jobs.ts';
import { ingested } from '@/lib/monitor.ts';
import { listNotifications, markRead } from '@/lib/notify.ts';
import { recordCall } from '@/lib/metrics.ts';
import { SSO_COOKIE, finishSso, startSso } from '@/lib/oidc.ts';
import { limit } from '@/lib/ratelimit.ts';
import { syncSoon } from '@/lib/edms.ts';
import { commitRegister, previewRegister, registerTemplate } from '@/lib/register.ts';
import { decideConflict, deleteProjectDocCategory, listProjectConflicts, listProjectDocCategories, scanProjectConflicts, setDocumentPrecedence, setProjectDocCategory } from '@/lib/conflicts.ts';
import { createTemplateMapping, deleteTemplateMapping, exportRoundTripWithMapping, importCommentsWithMapping, inspectUploadedTemplate, listTemplateMappings, updateTemplateMapping } from '@/lib/excel/roundtrip.ts';
import { addReference, assertCanAddReference, removeReference, setApproval } from '@/lib/references.ts';
import { MAX_IMPORT_BYTES, commitImport, previewImport, template } from '@/lib/import.ts';
import { can } from '@/lib/permissions.ts';
import { addCustomer, changeProject, createDocument, createProject, createRevision, saveAdminPermissions, saveMember, saveUser, setClosureRules, setCriteria, setDocumentAccess, setKnowledgeState } from '@/lib/projects.ts';
import { projectReport } from '@/lib/report.ts';
import { compareRevisions } from '@/lib/revisions.ts';
import { refuseViruses } from '@/lib/scan.ts';
import { clientIp, currentUser } from '@/lib/session.ts';
import { id as validId, type Input } from '@/lib/validate.ts';

/** `raw` is a file that has not been read yet: the request body itself. */
type Call = { ctx: Ctx; id: number; input: Input; file: File | null; raw: Incoming | null; url: URL };
type Handler = (c: Call) => Promise<unknown>;

const MAX_JSON = 1024 * 1024;
const XLSX = FILE_TYPES.xlsx;

const safeFilePart = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'export';

const download = (body: Buffer | string | ReadableStream<Uint8Array>, name: string, type: string, size?: number) => new Response(body instanceof ReadableStream ? body : new Uint8Array(Buffer.from(body)), {
  headers: { ...(size === undefined ? {} : { 'Content-Length': String(size) }), 'Content-Type': type, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'Cache-Control': 'no-store' },
});

async function importFile({ ctx, input, file }: Call) {
  if (!file) throw new AppError(400, 'Choose an Excel or PDF file.');
  if (file.size > MAX_IMPORT_BYTES) throw new AppError(413, 'Import files are limited to 10 MB.');
  const kind = extension(file.name);
  if (kind !== 'xlsx' && kind !== 'pdf') throw new AppError(400, 'Only .xlsx and .pdf files can be imported.');
  const project = validId(input, 'projectId', 'project');
  const bytes = Buffer.from(await file.arrayBuffer()), commit = input.mode === 'commit';
  const source = { kind, name: path.basename(file.name).slice(0, 200), bytes, input } as const;
  return ingested(kind === 'pdf' ? 'PDF' : 'EXCEL', commit, async () => {
    await refuseViruses(bytes);
    return commit ? commitImport(ctx, project, source, String(input.rows ?? '').split(',').map(Number).filter(Number.isInteger)) : previewImport(ctx, project, source);
  });
}

async function register({ ctx, id, input, file }: Call) {
  if (!file) throw new AppError(400, 'Choose an Excel file.');
  if (file.size > MAX_IMPORT_BYTES) throw new AppError(413, 'Import files are limited to 10 MB.');
  if (extension(file.name) !== 'xlsx') throw new AppError(400, 'Only .xlsx files can be imported.');
  const bytes = Buffer.from(await file.arrayBuffer()), commit = input.mode === 'commit';
  return ingested<unknown>('REGISTER', commit, async () => {
    await refuseViruses(bytes);
    return commit ? commitRegister(ctx, id, path.basename(file.name).slice(0, 200), bytes, String(input.rows ?? '').split(',').map(Number).filter(Number.isInteger)) : previewRegister(ctx, id, bytes);
  });
}

/** A file at once, or the page where a large one appears when it is ready. */
const exportAs = (kind: ExportKind): Handler => async ({ ctx, url }) => {
  const out = await exportCsv(ctx, kind, Object.fromEntries(url.searchParams) as Filters);
  return 'csv' in out ? download(out.csv, `${kind.toLowerCase()}.csv`, 'text/csv; charset=utf-8') : new Response(null, { status: 303, headers: { Location: '/exports' } });
};

async function readExcelUpload(file: File | null, required = true): Promise<{ bytes: Buffer; name: string } | null> {
  if (!file) {
    if (required) throw new AppError(400, 'Choose an Excel workbook (.xlsx).');
    return null;
  }
  if (file.size > MAX_IMPORT_BYTES) throw new AppError(413, 'Excel files are limited to 10 MB.');
  const bytes = Buffer.from(await file.arrayBuffer());
  await refuseViruses(bytes);
  return { bytes, name: path.basename(file.name).slice(0, 200) };
}

const ROUTES: Record<string, Handler> = {
  'POST projects': ({ ctx, input }) => createProject(ctx, input),
  'POST projects/:id': ({ ctx, id, input }) => changeProject(ctx, id, input),
  'POST projects/:id/criteria': ({ ctx, id, input }) => setCriteria(ctx, id, input),
  'POST projects/:id/documents': ({ ctx, id, input }) => createDocument(ctx, id, input),
  'POST projects/:id/register': register,
  'POST projects/:id/edms': ({ ctx, id }) => syncSoon(ctx, id),
  'GET projects/:id/doc-categories': ({ ctx, id }) => listProjectDocCategories(ctx.user, id),
  'POST projects/:id/doc-categories': ({ ctx, id, input }) => setProjectDocCategory(ctx, id, input),
  'POST projects/:id/doc-categories/remove': ({ ctx, id, input }) => deleteProjectDocCategory(ctx, id, input),
  'GET projects/:id/conflicts': ({ ctx, id, url }) => listProjectConflicts(ctx.user, id, {
    status: url.searchParams.get('status') ?? undefined,
    precedenceStatus: url.searchParams.get('precedenceStatus') ?? undefined,
  }),
  'POST projects/:id/conflicts/scan': ({ ctx, id }) => scanProjectConflicts(ctx, id),
  'POST conflicts/:id/assess': ({ ctx, id, input }) => decideConflict(ctx, id, input),
  'POST projects/:id/excel/inspect': async ({ ctx, id, file }) => {
    const up = (await readExcelUpload(file, true))!;
    return inspectUploadedTemplate(ctx, id, up.bytes, up.name);
  },
  'GET projects/:id/template-mappings': ({ ctx, id, url }) =>
    listTemplateMappings(ctx.user, id, url.searchParams.get('customer') ?? undefined),
  'POST projects/:id/template-mappings': async ({ ctx, id, input, file }) => {
    const up = (await readExcelUpload(file, true))!;
    return createTemplateMapping(ctx, id, input, up.bytes, up.name);
  },
  'POST template-mappings/:id': async ({ ctx, id, input, file }) => {
    const up = await readExcelUpload(file, false);
    return updateTemplateMapping(ctx, id, input, up?.bytes, up?.name);
  },
  'POST template-mappings/:id/remove': ({ ctx, id }) => deleteTemplateMapping(ctx, id),
  'POST template-mappings/:id/import': async ({ ctx, id, input, file }) => {
    const up = (await readExcelUpload(file, true))!;
    const revRaw = input.defaultRevisionId !== undefined && input.defaultRevisionId !== '' ? Number(input.defaultRevisionId) : null;
    if (revRaw !== null && (!Number.isInteger(revRaw) || revRaw <= 0)) throw new AppError(400, 'Invalid defaultRevisionId.');
    return importCommentsWithMapping(ctx, id, up.bytes, up.name, {
      defaultRevisionId: revRaw,
      defaultDiscipline: typeof input.defaultDiscipline === 'string' ? input.defaultDiscipline : null,
    });
  },
  'GET template-mappings/:id/export': async ({ ctx, id, url }) => {
    const rawRev = url.searchParams.get('revisionId');
    const revisionId = rawRev ? Number(rawRev) : null;
    if (revisionId !== null && (!Number.isInteger(revisionId) || revisionId <= 0)) throw new AppError(400, 'Invalid revisionId parameter.');
    const out = await exportRoundTripWithMapping(ctx, id, {
      revisionId,
      revisionLabel: url.searchParams.get('revisionLabel') ?? undefined,
      summary: url.searchParams.get('summary') ?? undefined,
    });
    return download(out.buffer, safeFilePart(out.fileName), XLSX);
  },
  'GET register/template': async () => download(await registerTemplate(), 'document-register-template.xlsx', XLSX),
  'POST documents/:id/access': ({ ctx, id, input }) => setDocumentAccess(ctx, id, input),
  'POST documents/:id/precedence': ({ ctx, id, input }) => setDocumentPrecedence(ctx, id, input),
  'POST documents/:id/revisions': ({ ctx, id, input }) => createRevision(ctx, id, input),
  'POST revisions/:id/approval': ({ ctx, id, input }) => setApproval(ctx, id, input),
  'POST revisions/:id/reference': async ({ ctx, id, file }) => {
    await assertCanAddReference(ctx.user, id);
    return ingested('REFERENCE', false, () => store(file, ['pdf', 'txt'], (f) => addReference(ctx, id, f), { max: MAX_BUFFERED })); // read by the job
  },
  'POST references/:id/remove': ({ ctx, id }) => removeReference(ctx, id),
  'POST comments': ({ ctx, input }) => createComment(ctx, input),
  'POST comments/:id/act': ({ ctx, id, input }) => act(ctx, id, String(input.action), input),
  'POST comments/assign': ({ ctx, input }) => assignMany(ctx, input),
  'POST comments/:id/links': ({ ctx, id, input }) => changeLink(ctx, id, input),
  'POST comments/:id/ai': async ({ ctx, id, input }) => {
    limit(`ai ${ctx.user.id}`, 20);
    return waitForAi(ctx.user, await requestAi(ctx, id, input));
  },
  'POST comments/:id/evidence': async ({ ctx, id, input, file, raw }) => {
    await assertCanUpload(ctx.user, id); // before the first byte of it is read
    return store(raw ?? file, Object.keys(FILE_TYPES), (f) => addEvidence(ctx, id, input, f), { canWait: true });
  },
  'POST retention': ({ ctx, input }) => setRetention(ctx, input),
  'POST holds': ({ ctx, input }) => placeHold(ctx, input),
  'POST holds/:id': ({ ctx, id, input }) => releaseHold(ctx, id, input),
  'POST dispositions/:id': ({ ctx, id, input }) => decideDisposition(ctx, id, input),
  'POST notifications': ({ ctx, input }) => markRead(ctx, input),
  // The Activity menu asks for this only when it is opened, so the header on every page reads no lists. Both are the caller's own rows.
  'GET activity': async ({ ctx: { user } }) => {
    const [notices, files] = await Promise.all([listNotifications(user), listExports(user)]);
    return {
      notices: notices.filter((n) => !n.read_at).slice(0, 5).map((n) => ({ id: n.id, link: n.link, message: n.message, code: n.code ?? null })),
      exports: files.slice(0, 4).map((e) => ({ id: e.id, file_name: e.file_name, status: e.status, rows: e.rows, ready: e.status === 'READY' && !!e.mine && new Date(e.expires_at) > new Date() })),
    };
  },
  'POST jobs/retry': ({ ctx, input }) => retryJob(ctx, input),
  'POST account/password': ({ ctx, input }) => changePassword(ctx, input),
  'POST ai/:id': ({ ctx, id, input }) => decideAi(ctx, id, input),
  'POST import': importFile,
  'POST crs': ({ ctx, input }) => generateCrs(ctx, input),
  'POST crs/:id': ({ ctx, id, input }) => crsAct(ctx, id, String(input.action)),
  'POST knowledge/:id': ({ ctx, id, input }) => setKnowledgeState(ctx, id, input),
  'POST admin/users': ({ ctx, input }) => saveUser(ctx, input),
  'POST admin/members': ({ ctx, input }) => saveMember(ctx, input),
  'POST admin/customers': ({ ctx, input }) => addCustomer(ctx, input),
  'POST admin/closure-rules': ({ ctx, input }) => setClosureRules(ctx, input),
  'POST admin/permissions': ({ ctx, input }) => saveAdminPermissions(ctx, input),
  'GET import/template': async () => download(await template(), 'comment-import-template.xlsx', XLSX),
  'GET evidence/:id': async ({ ctx, id }) => {
    const e = await getEvidence(ctx.user, id);
    const f = await evidenceFile(ctx.user, e); // first, so a missing file is not logged as downloaded
    await auditExport(ctx, 'evidence', id, 'DOWNLOAD', new Map([[e.project_id, { comment_id: e.comment_id, file_name: e.file_name, version: e.version, sha256: e.sha256 }]])).catch(async (x) => { await f.stream.cancel(); throw x; });
    return download(f.stream, e.file_name, FILE_TYPES[extension(e.file_name)], f.size);
  },
  'GET crs/:id/export': async ({ ctx, id }) => {
    assertCanExport(ctx.user);
    const { crs } = await getCrs(ctx.user, id);
    await auditExport(ctx, 'crs', id, 'EXPORT', new Map([[crs.project_id, { format: 'xlsx', version: crs.version, status: crs.status }]]));
    return download(await crsWorkbook(crs as never), `CRS-${crs.snapshot.header.document}-Rev-${crs.snapshot.header.revision}-v${crs.version}.xlsx`, XLSX);
  },
  'GET export/comments': exportAs('COMMENTS'),
  'GET projects/:id/report': async ({ ctx, id }) => {
    if (!can(ctx.user.role, 'export.full')) throw forbidden('export records');
    const report = await projectReport(ctx.user, id);
    await auditExport(ctx, 'project report', id, 'EXPORT', new Map([[id, { format: 'xlsx' }]]));
    return download(await reportWorkbook(report), `Report-${report.project.code}-${report.generatedAt.slice(0, 10)}.xlsx`, XLSX);
  },
  'GET projects/:id/compare/export': async ({ ctx, id, url }) => {
    if (!can(ctx.user.role, 'export.full') && !can(ctx.user.role, 'export.limited')) throw forbidden('export records');
    const parseParam = (name: string, required = false): number | undefined => {
      const raw = url.searchParams.get(name);
      if (raw === null || raw === '') {
        if (required) throw new AppError(400, `Missing ${name} parameter.`);
        return undefined;
      }
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0 || n >= 2147483648) throw new AppError(400, `Invalid ${name} parameter.`);
      return n;
    };
    const docId = parseParam('doc', true)!;
    const fromRevId = parseParam('from');
    const toRevId = parseParam('to');
    const format = (url.searchParams.get('format') ?? 'xlsx').toLowerCase();
    if (format !== 'csv' && format !== 'xlsx') throw new AppError(400, 'Format must be csv or xlsx.');
    const cmp = await compareRevisions(ctx.user, id, docId, fromRevId, toRevId);
    if (!cmp.from || !cmp.to) throw new AppError(409, 'Select two revisions to export a comparison.');
    const rowCount = cmp.rows.new.length + cmp.rows.repeated.length + cmp.rows.unresolved.length + cmp.rows.closed.length + cmp.rows.superseded.length;
    const base = `Compare-${safeFilePart(cmp.document.number)}-Rev-${safeFilePart(cmp.from.rev)}-vs-${safeFilePart(cmp.to.rev)}`;
    const body = format === 'csv' ? comparisonCsv(cmp) : await comparisonWorkbook(cmp);
    await auditExport(ctx, 'revision comparison', cmp.document.id, 'EXPORT', new Map([[id, {
      format,
      document: cmp.document.number,
      fromRev: cmp.from.rev,
      toRev: cmp.to.rev,
      rows: rowCount,
    }]]));
    if (format === 'csv') return download(body, `${base}.csv`, 'text/csv; charset=utf-8');
    return download(body, `${base}.xlsx`, XLSX);
  },
  'GET export/audit': exportAs('AUDIT'),
  'GET exports/:id': async ({ ctx, id }) => {
    const { name, bytes } = await openExport(ctx, id);
    return download(bytes, name, 'text/csv; charset=utf-8');
  },
};

async function readBody(req: Request): Promise<{ input: Input; file: File | null; raw: Incoming | null }> {
  const multipart = req.headers.get('content-type')?.startsWith('multipart/form-data');
  const length = Number(req.headers.get('content-length') ?? NaN);
  if (!Number.isFinite(length)) throw new AppError(411, 'The request must state its length.');
  // A large file comes as the body itself, its name and the other fields in headers. Only the route that wants it reads it.
  if (req.headers.get('content-type') === 'application/octet-stream') {
    if (length > MAX_UPLOAD) throw new AppError(413, `Files are limited to ${MAX_UPLOAD / 1048576} MB.`);
    const field = (h: string) => { try { return decodeURIComponent(req.headers.get(h) ?? ''); } catch { throw new AppError(400, 'The request could not be read.'); } };
    let input: Input;
    try { input = JSON.parse(field('x-fields') || '{}') as Input; } catch { throw new AppError(400, 'The request could not be read.'); }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400, 'The request could not be read.');
    const { body } = req;
    return { input, file: null, raw: body && { name: field('x-file-name'), size: length, stream: () => body } };
  }
  if (length > (multipart ? MAX_BUFFERED + MAX_JSON : MAX_JSON)) throw new AppError(413, 'The request is too large.');
  if (!multipart) {
    const v: unknown = await req.json().catch(() => null);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new AppError(400, 'The request could not be read.');
    return { input: v as Input, file: null, raw: null };
  }
  const input: Input = {};
  let file: File | null = null;
  for (const [k, v] of await req.formData()) {
    if (typeof v === 'string') input[k] = v;
    else if (v.size) file = v;
  }
  return { input, file, raw: null };
}

async function handle(req: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const started = performance.now();
  const res = await answer(req, context);
  recordCall(performance.now() - started, res.status);
  return res;
}

async function answer(req: Request, { params }: { params: Promise<{ path: string[] }> }): Promise<Response> {
  try {
    const parts = (await params).path;
    // For load balancers: is the app up and can it reach the database? Says nothing else.
    if (req.method === 'GET' && parts.join('/') === 'health') return pool.query('select 1').then(() => Response.json({ ok: true }), () => Response.json({ ok: false }, { status: 503 }));
    const url = new URL(req.url);
    let input: Input = {}, file: File | null = null, raw: Incoming | null = null;
    if (req.method !== 'GET') {
      // Same-origin only: together with the SameSite cookie this stops cross-site form posts.
      const origin = req.headers.get('origin');
      if (origin && new URL(origin).host !== req.headers.get('host')) throw new AppError(403, 'Cross-site requests are not allowed.');
      ({ input, file, raw } = await readBody(req));
    }
    const jar = await cookies();
    const secure = process.env.COOKIE_SECURE === 'true';
    if (req.method === 'GET' && parts.join('/') === 'sso/start') {
      limit(`login ${await clientIp()}`, 30);
      const s = await startSso();
      jar.set(SSO_COOKIE, s.cookie, { httpOnly: true, sameSite: 'lax', secure, path: '/api/sso', maxAge: 600 });
      return new Response(null, { status: 302, headers: { Location: s.url, 'Cache-Control': 'no-store' } });
    }
    if (req.method === 'GET' && parts.join('/') === 'sso/callback') {
      limit(`login ${await clientIp()}`, 30);
      const remembered = jar.get(SSO_COOKIE)?.value;
      jar.set(SSO_COOKIE, '', { path: '/api/sso', maxAge: 0 });
      // Back to the app's own address, never to one named in the request.
      const home = new URL('/', process.env.OIDC_REDIRECT_URL), go = (to: string) => new Response(null, { status: 302, headers: { Location: new URL(to, home).href, 'Cache-Control': 'no-store' } });
      try {
        jar.set(SESSION_COOKIE, await finishSso(url.searchParams, remembered), { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: SESSION_HOURS * 3600 });
        return go('/');
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        return go('/login?sso=failed');
      }
    }
    if (req.method === 'POST' && parts.join('/') === 'login') {
      limit(`login ${await clientIp()}`, 30);
      const token = await login(String(input.email ?? ''), String(input.password ?? '').slice(0, 200));
      jar.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: SESSION_HOURS * 3600 });
      return Response.json({ redirect: '/' });
    }
    if (req.method === 'POST' && parts.join('/') === 'logout') {
      await logout(jar.get(SESSION_COOKIE)?.value);
      jar.delete(SESSION_COOKIE);
      return Response.json({ redirect: '/login' });
    }
    const user = await currentUser();
    if (!user) throw new AppError(401, 'Your session has ended. Sign in again.');
    limit(`${req.method} ${user.id}`, req.method === 'GET' ? 300 : 120);
    const at = parts.findIndex((x) => /^[0-9]{1,9}$/.test(x));
    const key = `${req.method} ${parts.map((x, i) => (i === at ? ':id' : x)).join('/')}`;
    if (!Object.hasOwn(ROUTES, key)) throw notFound();
    const out = await ROUTES[key]({ ctx: { user, ip: await clientIp() }, id: at < 0 ? 0 : Number(parts[at]), input, file, raw, url }).catch(async (e: unknown) => {
      // Refused before it was read: take the rest all the same, or the browser reports a broken connection instead of the reason.
      if (raw && req.body && !req.body.locked) await req.body.pipeTo(new WritableStream()).catch(() => {});
      throw e;
    });
    return out instanceof Response ? out : Response.json(out);
  } catch (e) {
    if (e instanceof AppError) return Response.json({ error: e.message, details: e.details }, { status: e.status });
    // Two changes that wait for each other: the database stops one of them, which is rolled back whole.
    const code = (e as { code?: string }).code;
    if (code === '40P01' || code === '40001') return Response.json({ error: 'Someone else changed this at the same moment. Nothing was saved. Try again.' }, { status: 409 });
    console.error('[api]', req.method, new URL(req.url).pathname, e);
    return Response.json({ error: 'Something failed on the server. Nothing was saved.' }, { status: 500 });
  }
}

export { handle as GET, handle as POST };
