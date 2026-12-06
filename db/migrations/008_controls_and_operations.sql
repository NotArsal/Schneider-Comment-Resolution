-- Configurable closure rules and administrator permissions, limits on single documents, reminders, alerts,
-- evidence that waits for storage, and no search vectors for retired knowledge.

-- ---- Configurable administrator permissions (4.3, "Per config."). Set by the platform administrator, so nobody widens their own.
create table settings (
  key        text primary key,
  value      jsonb not null,
  updated_by int references users,
  updated_at timestamptz not null default now()
);
insert into settings (key, value) values ('admin_permissions', '{"read": true, "create": false, "edit": false}');
grant select on settings to ecp_app;
grant update (value, updated_by, updated_at) on settings to ecp_app;
alter table settings enable row level security;
create policy read on settings for select using (true);
create policy change on settings for update using (app_role() = 'PLATFORM_ADMIN') with check (app_role() = 'PLATFORM_ADMIN' and updated_by = app_user());

create or replace function my_projects() returns int[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(m.project_id), '{}') from project_members m
  join users u on u.id = m.user_id join projects p on p.id = m.project_id
  where m.user_id = app_user() and u.active and u.role <> 'PLATFORM_ADMIN' and (u.customer_id is null or u.customer_id = p.customer_id)
    and (u.role <> 'ADMIN' or (select (value->>'read')::boolean from settings where key = 'admin_permissions'))
$$;

-- ---- Closure conditions by customer, or by project when the project has its own (9.4)
alter table customers add column closure_rules jsonb not null default '{"evidence": true, "reference": true, "crs": true}';
alter table projects add column closure_rules jsonb; -- null: the customer's rules
create function closure_rules_valid(r jsonb) returns boolean language sql immutable as
$$ select r is null or (jsonb_typeof(r->'evidence') = 'boolean' and jsonb_typeof(r->'reference') = 'boolean' and jsonb_typeof(r->'crs') = 'boolean') $$;
alter table customers add check (closure_rules_valid(closure_rules) is true);
alter table projects add check (closure_rules_valid(closure_rules) is true);

-- The administrator sets these without being a member of the project (Table 2: configuration).
create function set_closure_rules(p_customer int, p_project int, p_rules jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app_role() is distinct from 'ADMIN' then raise exception 'only an administrator can change the closure rules'; end if;
  if p_project is null then update customers set closure_rules = p_rules where id = p_customer;
  else update projects set closure_rules = p_rules where id = p_project; end if;
  if not found then raise exception 'not found'; end if;
end $$;
revoke execute on function set_closure_rules(int, int, jsonb) from public;
grant execute on function set_closure_rules(int, int, jsonb) to ecp_app;

create function create_customer(p_name text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare i int;
begin
  if app_role() is distinct from 'ADMIN' then raise exception 'only an administrator can add a customer'; end if;
  insert into customers (name) values (p_name) returning id into i;
  return i;
end $$;
revoke execute on function create_customer(text) from public;
grant execute on function create_customer(text) to ecp_app;

-- ---- Security class and access limits on single documents (8.2, 10.4, 12.3)
alter table documents
  add column security_class text not null default 'INTERNAL' check (security_class in ('PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED')),
  add column limited boolean not null default false;
grant update (security_class, limited) on documents to ecp_app;

create table document_access (
  document_id int not null,
  project_id  int not null,
  user_id     int not null,
  granted_by  int not null references users,
  at          timestamptz not null default now(),
  primary key (document_id, user_id),
  foreign key (document_id, project_id) references documents (id, project_id),
  foreign key (project_id, user_id) references project_members (project_id, user_id) on delete cascade -- leaving the project ends it
);
grant select, insert, delete on document_access to ecp_app;

-- A limited document is seen only by the people listed, the project's managers and its auditors.
create function my_blocked_documents() returns int[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(d.id), '{}') from documents d where d.limited and coalesce(app_role(), '') not in ('PROJECT_MANAGER', 'AUDITOR')
    and not exists (select 1 from document_access a where a.document_id = d.id and a.user_id = app_user())
$$;
create function my_blocked_revisions() returns int[] language sql stable security definer set search_path = public, pg_temp as
$$ select coalesce(array_agg(id), '{}') from revisions where document_id = any (my_blocked_documents()) $$;
/* Whether someone else could see a document of one of your projects, so work is not given to a person who cannot open it. */
create function sees_document(p_user int, p_document int) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from documents d join users u on u.id = p_user where d.id = p_document and d.project_id = any (my_projects())
    and (not d.limited or u.role in ('PROJECT_MANAGER', 'AUDITOR') or exists (select 1 from document_access a where a.document_id = d.id and a.user_id = u.id)))
$$;
revoke execute on function my_blocked_documents(), my_blocked_revisions(), sees_document(int, int) from public;
grant execute on function my_blocked_documents(), my_blocked_revisions(), sees_document(int, int) to ecp_app;

-- Restrictive: these add to the project rules, they never widen them. Revisions, evidence, responses and the rest follow
-- because their own rules look the document or comment up.
create policy limited on documents as restrictive using (id <> all ((select my_blocked_documents())::int[]));
create policy limited on comments as restrictive using (document_id <> all ((select my_blocked_documents())::int[]));
do $$ declare t text; begin
  foreach t in array array['crs', 'knowledge', 'reference_files', 'reference_chunks'] loop
    execute format('create policy limited on %I as restrictive using (revision_id <> all ((select my_blocked_revisions())::int[]))', t);
  end loop;
end $$;
create policy limited on notifications as restrictive for select using (comment_id is null or exists (select 1 from comments c where c.id = comment_id));
-- Managers and auditors see every document of their project, so only the administrator's view of the audit trail needs this.
create policy limited on audit_log as restrictive for select using ((select app_role()) is distinct from 'ADMIN' or project_id is null or case
  when entity = 'comment' then exists (select 1 from comments c where c.id = entity_id)
  when new_value ? 'comment_id' then exists (select 1 from comments c where c.id = (new_value->>'comment_id')::int)
  when entity = 'document' then exists (select 1 from documents d where d.id = entity_id)
  when entity = 'revision' then exists (select 1 from revisions r where r.id = entity_id)
  when entity = 'reference' then exists (select 1 from reference_files f where f.id = entity_id)
  when entity = 'crs' then entity_id is null or exists (select 1 from crs where crs.id = entity_id)
  when entity = 'knowledge' then exists (select 1 from knowledge k where k.id = entity_id)
  else true end);

alter table document_access enable row level security;
create policy read on document_access for select using (exists (select 1 from documents d where d.id = document_id));
create policy add on document_access for insert with check ((select app_role()) = 'PROJECT_MANAGER' and granted_by = app_user() and exists (select 1 from documents d where d.id = document_id));
create policy remove on document_access for delete using ((select app_role()) = 'PROJECT_MANAGER' and exists (select 1 from documents d where d.id = document_id));

create function only_managers_limit() returns trigger language plpgsql as $$
begin
  if app_user() is not null and app_role() is distinct from 'PROJECT_MANAGER' then raise exception 'only a project manager can limit a document'; end if;
  return new;
end $$;
create trigger documents_limit before update of limited on documents for each row when (old.limited is distinct from new.limited) execute function only_managers_limit();

-- ---- Reminders before a due date, and once when it has passed (Figure 6)
alter table notifications alter column created_by drop not null; -- null: the system
create table reminders (
  kind      text not null check (kind in ('DUE_SOON', 'OVERDUE')),
  target    text not null check (target in ('COMMENT', 'ACTION')),
  target_id int not null,
  user_id   int not null references users,
  due_date  date not null, -- a new date is reminded again
  at        timestamptz not null default now(),
  primary key (kind, target, target_id, user_id, due_date)
);
alter table reminders enable row level security; -- no policy: only the function below uses it

create function send_reminders(p_days int, p_ended text[]) returns int language sql security definer set search_path = public, pg_temp as $$
  with due as (
    select 'COMMENT' as target, c.id as target_id, c.id as comment_id, c.project_id, c.due_date, u.id as user_id
      from comments c join projects p on p.id = c.project_id and p.status = 'ACTIVE'
      join project_members m on m.project_id = c.project_id join users u on u.id = m.user_id and u.active
      where c.due_date <= current_date + p_days and c.status <> all (p_ended)
        and (u.id = c.responsible_id or (c.responsible_id is null and u.role = 'PROJECT_MANAGER'))
    union all
    select 'ACTION', a.id, c.id, c.project_id, a.due_date, u.id
      from actions a join comments c on c.id = a.comment_id and c.status <> all (p_ended) join projects p on p.id = c.project_id and p.status = 'ACTIVE'
      join project_members m on m.project_id = c.project_id and m.user_id = a.assignee_id join users u on u.id = a.assignee_id and u.active
      where a.state = 'OPEN' and a.due_date <= current_date + p_days
  ), fresh as (
    insert into reminders (kind, target, target_id, user_id, due_date)
      select case when due_date < current_date then 'OVERDUE' else 'DUE_SOON' end, target, target_id, user_id, due_date from due
      on conflict do nothing returning *
  ), sent as (
    insert into notifications (user_id, project_id, comment_id, link, message)
      select f.user_id, d.project_id, d.comment_id, '/comments/' || d.comment_id,
        'CMT-' || lpad(d.comment_id::text, 5, '0') || ': ' || case f.target when 'ACTION' then 'an action for you ' else '' end
          || case when f.kind = 'OVERDUE' then 'was due ' || f.due_date || ' and is overdue'
                  when f.due_date = current_date then 'is due today' else 'is due ' || f.due_date end
      from fresh f join due d using (target, target_id, user_id) returning 1
  ) select count(*)::int from sent
$$;
revoke execute on function send_reminders(int, text[]) from public;
grant execute on function send_reminders(int, text[]) to ecp_app;

-- ---- Evidence whose file could not be stored yet (Table 10): kept here until the background job stores it
alter table evidence add column upload_state text not null default 'STORED' check (upload_state in ('STORED', 'PENDING'));
grant update (upload_state) on evidence to ecp_app;
create table pending_uploads (
  storage_key text primary key references evidence (storage_key),
  bytes       bytea not null,
  created_at  timestamptz not null default now()
);
grant select, insert, delete on pending_uploads to ecp_app;
alter table pending_uploads enable row level security;
create policy mine on pending_uploads using (exists (select 1 from evidence e where e.storage_key = pending_uploads.storage_key));
alter table jobs drop constraint jobs_kind_check, add constraint jobs_kind_check check (kind in ('EMBED_COMMENT', 'EMBED_KNOWLEDGE', 'INGEST_REFERENCE', 'STORE_FILE'));

-- ---- Alerts (16.1, 22). Written by the background worker, which has no user; read by administrators.
create table alerts (
  id        int generated always as identity primary key,
  source    text not null, -- 'shared', or the server process the alert is about
  kind      text not null,
  message   text not null,
  opened_at timestamptz not null default now(),
  last_at   timestamptz not null default now(),
  closed_at timestamptz
);
create unique index one_open_alert on alerts (source, kind) where closed_at is null;
grant select, insert on alerts to ecp_app;
grant update (message, last_at, closed_at) on alerts to ecp_app;
alter table alerts enable row level security;
create policy worker on alerts using (app_user() is null);
create policy read on alerts for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));

-- Counts only, for the worker's checks.
create function worker_counts() returns table (jobs_dead int, oldest_job_seconds int, reference_files_failed int, uploads_waiting int, connections int, max_connections int, backup_hours int)
language sql stable security definer set search_path = public, pg_temp as $$
  select (select count(*)::int from jobs where status = 'DEAD'),
    (select coalesce(extract(epoch from now() - min(run_at)), 0)::int from jobs where status = 'QUEUED' and run_at <= now()),
    (select count(*)::int from reference_files where status = 'FAILED'),
    (select count(*)::int from evidence where upload_state = 'PENDING'),
    (select count(*)::int from pg_stat_activity where datname = current_database()),
    current_setting('max_connections')::int,
    (select extract(epoch from now() - updated_at)::int / 3600 from settings where key = 'last_backup') -- scripts/backup.sh; null: never
$$;
revoke execute on function worker_counts() from public;
grant execute on function worker_counts() to ecp_app;

-- ---- Retired knowledge and removed AI copies lose their search vectors (Table 16). The records themselves stay.
create function drop_retired_vector() returns trigger language plpgsql as $$
begin
  new.embedding := null;
  new.embedding_model := null;
  return new;
end $$;
create trigger knowledge_retired before update on knowledge for each row when (new.state = 'RETIRED') execute function drop_retired_vector();

create function drop_removed_vectors() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update reference_chunks set embedding = null, embedding_model = null where file_id = new.id;
  return null;
end $$;
create trigger reference_removed after update of status on reference_files for each row when (new.status = 'REMOVED') execute function drop_removed_vectors();

update knowledge set embedding = null, embedding_model = null where state = 'RETIRED';
update reference_chunks k set embedding = null, embedding_model = null from reference_files f where f.id = k.file_id and f.status = 'REMOVED';
