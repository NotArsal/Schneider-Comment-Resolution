-- Meaning-based embeddings, AI reference documents, related comments, notifications, background jobs.

-- ---- Embeddings: filled by the app or the embedding job; old word-hash vectors are not comparable, so drop them.
alter table comments  alter column embedding drop not null, add column embedding_model text;
alter table knowledge alter column embedding drop not null, add column embedding_model text;
update comments set embedding = null;
update knowledge set embedding = null;
grant update (embedding, embedding_model) on comments, knowledge to ecp_app;
create index on knowledge using gin (to_tsvector('english', problem));

-- ---- Comments and responses
alter table comments add column proposed_resolution text; -- what change would satisfy the reviewer
alter table responses add column disposition text check (disposition in ('ACCEPTED', 'ACCEPTED_AS_NOTED', 'NOTED', 'NOT_ACCEPTED'));

-- ---- AI records
alter table ai_records drop constraint ai_records_kind_check;
alter table ai_records add constraint ai_records_kind_check check (kind in ('CLASSIFY', 'SIMILAR', 'SUMMARIZE', 'DRAFT', 'RELATED'));
alter table ai_records add column latency_ms int;

-- ---- Document approval status (8.2) and AI reference copies (11.1). The EDMS still owns the document.
alter table revisions add column approval_status text not null default 'FOR_REVIEW' check (approval_status in ('FOR_REVIEW', 'APPROVED'));
grant update (approval_status) on revisions to ecp_app;

create table reference_files (
  id          int generated always as identity primary key,
  project_id  int not null references projects,
  revision_id int not null references revisions,
  file_name   text not null,
  storage_key text not null unique,
  size        int not null,
  sha256      text not null,
  status      text not null default 'QUEUED' check (status in ('QUEUED', 'READY', 'FAILED', 'REMOVED')),
  message     text,
  pages       int,
  uploaded_by int not null references users,
  uploaded_at timestamptz not null default now()
);
create unique index one_reference_per_revision on reference_files (revision_id) where status in ('QUEUED', 'READY');

create table reference_chunks (
  id              int generated always as identity primary key,
  file_id         int not null references reference_files,
  project_id      int not null references projects,
  revision_id     int not null references revisions,
  page            int not null,
  body            text not null,
  flagged         boolean not null default false, -- looks like instructions to an AI: kept, never retrieved
  embedding       vector(384),
  embedding_model text
);
create index on reference_chunks (project_id, revision_id);
create index on reference_chunks using gin (to_tsvector('english', body));

-- ---- Related comments, confirmed by a person (Table 7, traceability assistance)
create table comment_links (
  id         int generated always as identity primary key,
  comment_a  int not null references comments,
  comment_b  int not null references comments,
  reason     text not null default '',
  created_by int not null references users,
  created_at timestamptz not null default now(),
  check (comment_a < comment_b),
  unique (comment_a, comment_b)
);

-- ---- Notifications: written in the same transaction as the change they report
create table notifications (
  id         int generated always as identity primary key,
  user_id    int not null references users,
  project_id int not null references projects,
  comment_id int references comments,
  link       text not null,
  message    text not null,
  created_by int not null references users,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index on notifications (user_id, read_at);

-- ---- Background jobs: a transactional outbox with retries and a dead-letter state (13.1)
create table jobs (
  id         int generated always as identity primary key,
  kind       text not null check (kind in ('EMBED_COMMENT', 'EMBED_KNOWLEDGE', 'INGEST_REFERENCE')),
  target_id  int not null,
  status     text not null default 'QUEUED' check (status in ('QUEUED', 'RUNNING', 'DONE', 'DEAD')),
  attempts   int not null default 0,
  run_at     timestamptz not null default now(),
  started_at timestamptz,
  last_error text,
  created_by int not null references users, -- the job runs with this person's access, never more
  created_at timestamptz not null default now()
);
create index on jobs (status, run_at);

grant select, insert on reference_files, reference_chunks, comment_links, notifications, jobs to ecp_app;
grant update (status, message, pages) on reference_files to ecp_app;
grant update (embedding, embedding_model) on reference_chunks to ecp_app;
grant update (read_at) on notifications to ecp_app;
grant update (status, attempts, run_at, started_at, last_error) on jobs to ecp_app;
grant delete on comment_links to ecp_app;

alter table reference_files enable row level security;
create policy mine on reference_files using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]))
  with check ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]) and exists (select 1 from revisions r join documents d on d.id = r.document_id where r.id = revision_id and d.project_id = reference_files.project_id));
alter table reference_chunks enable row level security;
create policy mine on reference_chunks using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]))
  with check ((select app_role()) <> 'CUSTOMER' and exists (select 1 from reference_files f where f.id = file_id and f.project_id = reference_chunks.project_id and f.revision_id = reference_chunks.revision_id));
alter table comment_links enable row level security;
create policy mine on comment_links using ((select app_role()) <> 'CUSTOMER'
  and exists (select 1 from comments c where c.id = comment_a) and exists (select 1 from comments c where c.id = comment_b))
  with check ((select app_role()) <> 'CUSTOMER' and exists (select 1 from comments a join comments b on b.id = comment_b and b.project_id = a.project_id where a.id = comment_a));

-- You read only your own notifications; you can send one only about your project, to a member of it.
alter table notifications enable row level security;
create policy read on notifications for select using (user_id = app_user());
create policy mark on notifications for update using (user_id = app_user());
create policy send on notifications for insert with check (created_by = app_user() and project_id = any ((select my_projects())::int[])
  and exists (select 1 from project_members m where m.project_id = notifications.project_id and m.user_id = notifications.user_id));

-- A person changes only their own password, after the app has checked the old one.
create function set_own_password(p_hash text) returns void language sql security definer set search_path = public, pg_temp as
$$ update users set password_hash = p_hash where id = app_user() and active $$;
revoke execute on function set_own_password(text) from public;
grant execute on function set_own_password(text) to ecp_app;

drop function system_counts();
create function system_counts() returns table (users int, sessions int, comments int, audit_rows int, jobs_waiting int, jobs_dead int, oldest_job_seconds int, reference_files_failed int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(app_role(), '') not in ('ADMIN', 'PLATFORM_ADMIN') then raise exception 'not allowed'; end if;
  return query select (select count(*)::int from public.users u where u.active), (select count(*)::int from public.sessions s where s.expires_at > now()),
    (select count(*)::int from public.comments), (select count(*)::int from public.audit_log),
    (select count(*)::int from public.jobs j where j.status in ('QUEUED', 'RUNNING')), (select count(*)::int from public.jobs j where j.status = 'DEAD'),
    (select coalesce(extract(epoch from now() - min(j.created_at)), 0)::int from public.jobs j where j.status = 'QUEUED'),
    (select count(*)::int from public.reference_files f where f.status = 'FAILED');
end $$;
revoke execute on function system_counts() from public;
grant execute on function system_counts() to ecp_app;
