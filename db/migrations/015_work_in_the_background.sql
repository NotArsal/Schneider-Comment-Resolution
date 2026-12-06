-- AI requests and large exports as background jobs (15.3: AI worker, export worker), and the mark of a job handed to a queue (13.1).

alter table jobs drop constraint jobs_kind_check, add constraint jobs_kind_check check (kind in ('EMBED_COMMENT', 'EMBED_KNOWLEDGE', 'INGEST_REFERENCE', 'STORE_FILE', 'AI_REQUEST', 'EXPORT'));
alter table jobs add column sent_at timestamptz;
grant update (sent_at) on jobs to ecp_app;

create table ai_requests (
  id           int generated always as identity primary key,
  comment_id   int not null references comments,
  kind         text not null check (kind in ('CLASSIFY', 'SIMILAR', 'SUMMARIZE', 'DRAFT', 'RELATED')),
  requested_by int not null references users,
  ip           text,
  status       text not null default 'QUEUED' check (status in ('QUEUED', 'DONE', 'FAILED')),
  record_id    int references ai_records,
  error        text,
  error_status int,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
create unique index one_open_ai_request on ai_requests (comment_id, kind, requested_by) where status = 'QUEUED'; -- pressing twice asks once
grant select, insert on ai_requests to ecp_app;
grant update (status, record_id, error, error_status, finished_at) on ai_requests to ecp_app;
alter table ai_requests enable row level security;
create policy mine on ai_requests using (requested_by = app_user() and exists (select 1 from comments c where c.id = comment_id));
create policy worker on ai_requests for update using (app_user() is null); -- tells that a request was given up, also when its person has gone
create policy worker_read on ai_requests for select using (app_user() is null);

create table exports (
  id          int generated always as identity primary key,
  user_id     int not null references users,
  kind        text not null check (kind in ('COMMENTS', 'AUDIT')),
  params      jsonb not null default '{}',
  ip          text,
  status      text not null default 'QUEUED' check (status in ('QUEUED', 'READY', 'FAILED', 'EXPIRED')),
  file_name   text not null,
  storage_key text unique,
  size        bigint,
  sha256      text,
  rows        int,
  projects    int[] not null default '{}', -- whose records are in it: it opens only while its owner still belongs to all of them
  error       text,
  created_at  timestamptz not null default now(),
  ready_at    timestamptz,
  expires_at  timestamptz
);
create index on exports (user_id, id);
grant select, insert on exports to ecp_app;
grant update (status, storage_key, size, sha256, rows, projects, error, ready_at, expires_at) on exports to ecp_app;
alter table exports enable row level security;
create policy mine on exports using (user_id = app_user());
create policy worker on exports using (app_user() is null); -- removes files that have expired

-- A message to oneself that a file is ready belongs to no project.
alter table notifications alter column project_id drop not null;
create policy own on notifications for insert with check (user_id = app_user() and created_by is null and project_id is null and comment_id is null and link = '/exports');
