-- Scheduled synchronization with the EDMS (8.2, 8.3): its own unchanging identifiers, and where each project stands.
alter table documents add column edms_id text;
alter table revisions add column edms_id text;
create unique index one_edms_document on documents (project_id, edms_id) where edms_id is not null;
create unique index one_edms_revision on revisions (document_id, edms_id) where edms_id is not null;
grant update (number, edms_id) on documents to ecp_app; -- a renumbered document stays the same document
grant update (rev, edms_id) on revisions to ecp_app;

create table edms_sync (
  project_id int primary key references projects,
  next_at    timestamptz not null default now(),
  last_ok_at timestamptz,
  attempts   int not null default 0, -- failures in a row
  last_error text,
  refused    jsonb not null default '[]', -- rows of the last run that were not taken over, and why
  counts     jsonb not null default '{}',
  seen       int not null default 0 -- documents the EDMS listed last time
);
grant select, insert, update on edms_sync to ecp_app;
alter table edms_sync enable row level security;
create policy read on edms_sync for select using (project_id = any ((select my_projects())::int[]) and (select app_role()) <> 'CUSTOMER');
create policy add on edms_sync for insert with check (project_id = any ((select my_projects())::int[]) and (select app_role()) in ('PROJECT_MANAGER', 'REVIEWER'));
create policy change on edms_sync for update using (project_id = any ((select my_projects())::int[]) and (select app_role()) in ('PROJECT_MANAGER', 'REVIEWER'));

/* Counts only, for the worker's checks: projects of the connector's account that fail, or that nobody has looked at for hours. */
create function edms_counts(account text) returns table (edms_failing int) language sql stable security definer set search_path = public, pg_temp as
$$ select count(*)::int from edms_sync s join projects p on p.id = s.project_id and p.status = 'ACTIVE'
     join project_members m on m.project_id = p.id join users u on u.id = m.user_id and lower(u.email) = lower(account)
   where s.attempts >= 3 or s.next_at < now() - interval '3 hours' $$;
revoke execute on function edms_counts(text) from public;
grant execute on function edms_counts(text) to ecp_app;
