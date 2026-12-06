// npm run load-test   Fills the THROWAWAY database ecp_test to the size in Table 14 and measures response times against the
// 2 second target (17.6): 1,000 projects, 100,000 documents with a revision each, 100,000 comments, 10,000 AI requests a day. Start the app against that database first; see docs/performance.md.
//   node scripts/load-test.ts prepare [comments]     node scripts/load-test.ts run [baseUrl] [users] [seconds]     node scripts/load-test.ts ai [requests] [a second]
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';

const owner = new URL(process.env.DATABASE_OWNER_URL!);
owner.pathname = '/ecp_test'; // never the real one
const app = new URL(process.env.DATABASE_URL!);
app.pathname = '/ecp_test';
process.env.DATABASE_URL = app.href;
for (const k of ['GROQ_API_KEY', 'ANTHROPIC_API_KEY', 'BEDROCK_MODEL', 'EVENT_BUS', 'JOB_QUEUE_URL']) process.env[k] = ''; // a load test never calls a paid service
const db = new pg.Client({ connectionString: owner.href });
await db.connect();
const USERS = 50, PROJECTS = 1000, DOCUMENTS = 100, MINE = 20; // documents in each project; projects of each person
const [mode, a, b, c] = process.argv.slice(2);

if (mode === 'prepare') {
  const n = Number(a ?? 100_000);
  const { rows: [have] } = await db.query(`select count(*)::int as n from comments where external_id like 'LOAD-%'`);
  console.log(`${have.n} load comments already there, adding ${Math.max(0, n - have.n)}`);
  await db.query('set session_replication_role = replica'); // no triggers while filling
  await db.query(`insert into users (email, name, role, password_hash) select 'load' || i || '@demo.test', 'Load ' || i, case when i % 5 = 0 then 'REVIEWER' when i % 7 = 0 then 'PROJECT_MANAGER' else 'ENGINEER' end, 'x:00' from generate_series(1, ${USERS}) i on conflict do nothing`);
  await db.query(`insert into users (email, name, role, password_hash) values ('loadall@demo.test', 'Load in every project', 'REVIEWER', 'x:00') on conflict do nothing`);
  await db.query(`insert into projects (customer_id, code, name, created_by) select 1 + i % 2, 'LOAD-' || i, 'Load project ' || i, 1 from generate_series(1, ${PROJECTS}) i on conflict do nothing`);
  await db.query(`insert into documents (project_id, number, title, doc_type, discipline, created_by) select p.id, p.code || '-D' || i, 'Load document', 'Drawing', 'Electrical', 1 from projects p, generate_series(1, ${DOCUMENTS}) i where p.code like 'LOAD-%' on conflict do nothing`);
  await db.query(`insert into revisions (document_id, rev, created_by) select d.id, 'A', 1 from documents d where d.number like 'LOAD-%' on conflict do nothing`);
  // Each person belongs to some projects, one person to all of them.
  await db.query(`insert into project_members (project_id, user_id, can_close) select p.id, u.id, true from users u join generate_series(0, ${MINE - 1}) k on true join lateral (select id from projects where code = 'LOAD-' || (1 + (u.id * 7 + k * 47) % ${PROJECTS})) p on true where u.email like 'load%' and u.email <> 'loadall@demo.test' on conflict do nothing`);
  await db.query(`insert into project_members (project_id, user_id) select p.id, u.id from projects p, users u where p.code like 'LOAD-%' and u.email = 'loadall@demo.test' on conflict do nothing`);
  // Comments sit on ten documents of each project.
  const { rowCount: places } = await db.query(`create temp table lr as select (row_number() over (order by md5(d.number)) - 1)::int as i, r.id as rev, d.id as doc, d.project_id as project, p.customer_id as customer
    from revisions r join documents d on d.id = r.document_id join projects p on p.id = d.project_id where d.number like 'LOAD-%' and d.number ~ '-D([1-9]|10)$'`);
  await db.query('create index on lr (i)');
  for (let at = have.n; at < n; at += 5000) {
    await db.query(`insert into comments (customer_id, project_id, document_id, revision_id, external_id, source, discipline, raw_text, normalized_text, location, category, priority, severity, due_date, status, responsible_id, embedding, embedding_model, created_by)
      select l.customer, l.project, l.doc, l.rev, 'LOAD-' || s, 'MANUAL', (array['Electrical','Mechanical','Structural','Documentation'])[1 + s % 4], t.x, lower(t.x), 'Sheet ' || s % 9, 'Electrical', (array['LOW','MEDIUM','HIGH','URGENT'])[1 + s % 4], (array['MINOR','MAJOR','CRITICAL'])[1 + s % 3],
        current_date + (s % 60 - 20), (array['NEW','IN_REVIEW','CLASSIFIED','RESPONSE_DRAFTED','APPROVAL_PENDING','CLOSED','CLOSED','CRS_PENDING'])[1 + s % 8], (select id from users where email = 'load' || (1 + s % ${USERS}) || '@demo.test'), v.e, 'Xenova/all-MiniLM-L6-v2', 1
      from generate_series($1::int, $2::int) s join lr l on l.i = s % ${places}
      cross join lateral (select 'Comment ' || s || ' about ' || (array['cable','breaker','relay','foundation','pump','interlock','legend','terminal'])[1 + s % 8] || ' ' || (array['rating','size','setting','depth','flow','logic','symbol','scope'])[1 + (s / 8) % 8] || ' not shown on item ' || s % 997 as x) t
      cross join lateral (select array_agg(random() - 0.5 + 0 * (s + g))::vector(384) as e from generate_series(1, 384) g) v`, [at + 1, Math.min(at + 5000, n)]);
    if (at % 20000 === 0) console.log(at);
  }
  await db.query(`insert into status_history (comment_id, to_status, action, user_id) select c.id, c.status, 'LOAD', 1 from comments c where c.external_id like 'LOAD-%' and not exists (select 1 from status_history h where h.comment_id = c.id)`);
  await db.query(`insert into responses (comment_id, version, body, created_by) select c.id, 1, 'Load response', 1 from comments c where c.external_id like 'LOAD-%' and c.status in ('RESPONSE_DRAFTED','APPROVAL_PENDING') and not exists (select 1 from responses r where r.comment_id = c.id)`);
  await db.query(`insert into audit_log (user_id, project_id, entity, entity_id, action, new_value, ip) select c.created_by, c.project_id, 'comment', c.id, 'LOAD', '{"status":"NEW"}', 'load' from comments c, generate_series(1, 4) where c.external_id like 'LOAD-%' and not exists (select 1 from audit_log where action = 'LOAD')`);
  await db.query('set session_replication_role = origin');
  await db.query('vacuum analyze');
  const { rows: [t] } = await db.query(`select (select count(*) from projects) as projects, (select count(*) from documents) as documents, (select count(*) from revisions) as revisions, (select count(*) from comments) as comments, (select count(*) from audit_log) as audit, pg_size_pretty(pg_database_size(current_database())) as size`);
  console.log(t);
} else if (mode === 'ai') {
  // Suggestions wait in the queue and are made by the workers; here the offline assistant makes them, in this process.
  const n = Number(a ?? 1000), rate = Number(b ?? 0); // all at once, or so many a second
  const { rows: want } = await db.query(`select c.id as comment, u.id as person from comments c join users u on u.id = c.responsible_id join project_members m on m.project_id = c.project_id and m.user_id = u.id where c.external_id like 'LOAD-%' and c.status in ('NEW', 'IN_REVIEW', 'CLASSIFIED') and u.role in ('ENGINEER', 'REVIEWER') order by random() limit $1`, [n]);
  const { rows: made } = await db.query(`insert into ai_requests (comment_id, kind, requested_by) select * from unnest($1::int[], $2::text[], $3::int[]) returning id, requested_by`, [want.map((w) => w.comment), want.map((_, i) => ['CLASSIFY', 'SIMILAR', 'DRAFT'][i % 3]), want.map((w) => w.person)]);
  await db.query(`insert into jobs (kind, target_id, created_by, run_at) select 'AI_REQUEST', x.target, x.person, now() + make_interval(secs => case when $3 > 0 then x.i / $3::float else 0 end) from unnest($1::int[], $2::int[]) with ordinality x(target, person, i)`, [made.map((m) => m.id), made.map((m) => m.requested_by), rate]);
  const { runNextJob } = await import('../lib/jobs.ts'), { embeddingsReady } = await import('../lib/embeddings.ts');
  await embeddingsReady();
  const t = performance.now();
  let done = 0;
  const until = Date.now() + (rate ? (n / rate) * 1000 + 2000 : 0);
  await Promise.all([1, 2, 3, 4].map(async () => { for (;;) { if (await runNextJob(['AI_REQUEST'])) done++; else if (Date.now() < until) await new Promise((d) => setTimeout(d, 100)); else return; } }));
  const s = (performance.now() - t) / 1000;
  const { rows: [r] } = await db.query(`select percentile_cont(0.95) within group (order by extract(epoch from r.finished_at - j.run_at)) as p95_seconds, count(*) filter (where r.status = 'DONE')::int as ok, count(*) filter (where r.status = 'FAILED')::int as failed, (array_agg(distinct r.error) filter (where r.error is not null))[1:3] as why from ai_requests r join jobs j on j.kind = 'AI_REQUEST' and j.target_id = r.id where r.id = any($1)`, [made.map((m) => m.id)]);
  console.log(`${done} requests in ${s.toFixed(1)} s with 4 at a time: ${(done / s).toFixed(1)} a second, ${Math.round(done / s * 86400).toLocaleString('en')} a day`, r);
  process.exit(0);
} else {
  const base = a ?? 'http://127.0.0.1:3001', users = Number(b ?? USERS), seconds = Number(c ?? 30);
  const sessions: { cookie: string; comments: number[]; project: number; rev: number }[] = [];
  const { rows } = await db.query(`select id, email from users where email like 'load%' order by email = 'loadall@demo.test' desc, id limit $1`, [users]);
  for (const u of rows) {
    const token = randomBytes(32).toString('base64url');
    await db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '1 hour')`, [createHash('sha256').update(token).digest('hex'), u.id]);
    const { rows: cs } = await db.query(`select c.id, c.project_id, c.revision_id from comments c join project_members m on m.project_id = c.project_id and m.user_id = $1 where c.external_id like 'LOAD-%' order by random() limit 30`, [u.id]);
    sessions.push({ cookie: `ecp_session=${token}`, comments: cs.map((x) => x.id), project: cs[0].project_id, rev: cs[0].revision_id });
  }
  const times = new Map<string, number[]>(), bad = new Map<string, number>();
  const pick = <T,>(x: T[]) => x[Math.floor(Math.random() * x.length)];
  let n = 0;
  const KINDS: Record<string, (s: (typeof sessions)[number]) => Promise<Response>> = {
    'home page': (s) => fetch(`${base}/`, { headers: { cookie: s.cookie } }),
    'comment list': (s) => fetch(`${base}/comments?project=${s.project}`, { headers: { cookie: s.cookie } }),
    'all my comments': (s) => fetch(`${base}/comments?assignee=me`, { headers: { cookie: s.cookie } }),
    'word search': (s) => fetch(`${base}/comments?q=${pick(['breaker rating', 'cable size', 'legend'])}`, { headers: { cookie: s.cookie } }),
    'meaning search': (s) => fetch(`${base}/comments?meaning=1&q=${pick(['conductor too small', 'missing symbols', 'protection setting'])}`, { headers: { cookie: s.cookie } }),
    'comment page': (s) => fetch(`${base}/comments/${pick(s.comments)}`, { headers: { cookie: s.cookie } }),
    'project page': (s) => fetch(`${base}/projects/${s.project}`, { headers: { cookie: s.cookie } }),
    'create comment': (s) => fetch(`${base}/api/comments`, { method: 'POST', headers: { cookie: s.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ revisionId: s.rev, text: `New load comment ${Date.now()} ${Math.random()} about spare terminals`, discipline: 'Electrical', confirmDuplicate: true }) }),
  };
  const MIX = ['home page', 'comment list', 'comment list', 'all my comments', 'word search', 'meaning search', 'comment page', 'comment page', 'comment page', 'project page', 'create comment'];
  const end = Date.now() + seconds * 1000;
  await Promise.all(sessions.map(async (s) => {
    while (Date.now() < end) {
      const kind = pick(MIX), t = performance.now();
      try {
        const r = await KINDS[kind](s);
        await r.arrayBuffer();
        if (r.status >= 400) bad.set(`${kind} ${r.status}`, (bad.get(`${kind} ${r.status}`) ?? 0) + 1);
        else (times.get(kind) ?? times.set(kind, []).get(kind)!).push(performance.now() - t);
      } catch { bad.set(`${kind} failed`, (bad.get(`${kind} failed`) ?? 0) + 1); }
      n++;
      await new Promise((d) => setTimeout(d, 300 + Math.random() * 700)); // people pause between clicks
    }
  }));
  const q = (x: number[], p: number) => Math.round(x[Math.min(x.length - 1, Math.floor(p * x.length))]);
  const all: number[] = [];
  console.log('operation          count    p50     p95     max  (ms)');
  for (const [k, v] of [...times].sort()) { v.sort((x, y) => x - y); all.push(...v); console.log(`${k.padEnd(17)} ${String(v.length).padStart(6)} ${String(q(v, 0.5)).padStart(6)} ${String(q(v, 0.95)).padStart(7)} ${String(q(v, 1)).padStart(7)}`); }
  all.sort((x, y) => x - y);
  console.log(`${'ALL'.padEnd(17)} ${String(all.length).padStart(6)} ${String(q(all, 0.5)).padStart(6)} ${String(q(all, 0.95)).padStart(7)} ${String(q(all, 1)).padStart(7)}   ${(n / seconds).toFixed(0)} requests/s, ${users} users`);
  console.log('problems:', Object.fromEntries(bad));
}
await db.end();
