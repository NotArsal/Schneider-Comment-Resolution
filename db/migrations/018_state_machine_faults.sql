-- Fixes for the faults found in the implicit state machines on 4 December 2026. Each part names the record it guards.

-- ---- Approved removal removes exactly the records that were proposed, not just as many (21.3)
alter table dispositions add column ids int[];

-- What a rule covers today. Holds, records still in use and records other records depend on are left out (21.3).
create or replace function due_records(p_class text, p_cutoff timestamptz) returns table (id int) language sql stable set search_path = public, pg_temp as $$
  select c.id from comments c join projects p on p.id = c.project_id
    where p_class = 'ENDED_COMMENTS' and c.disposed_at is null and p.status = 'CLOSED' and c.status in ('CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED')
      and (select max(h.at) from status_history h where h.comment_id = c.id) < p_cutoff and not held(c.project_id)
      and not exists (select 1 from knowledge k where k.comment_id = c.id and k.state <> 'RETIRED')
      -- A published sheet is a complete copy and is kept; one that is still being made needs its comments.
      and not exists (select 1 from crs_items i join crs s on s.id = i.crs_id where i.comment_id = c.id and s.status in ('DRAFT', 'REVIEW', 'APPROVED'))
      and not exists (select 1 from comments x where (x.duplicate_of = c.id or x.carried_from = c.id) and x.disposed_at is null)
  union all
  select a.id from ai_records a join comments c on c.id = a.comment_id
    where p_class = 'AI_CONTENT' and a.disposed_at is null and a.at < p_cutoff and not held(c.project_id)
      and (a.decision is not null or c.status in ('CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED'))
      and not exists (select 1 from responses r where r.ai_record_id = a.id and r.state in ('DRAFT', 'APPROVED') and c.disposed_at is null and c.status not in ('CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED'))
  union all
  select f.id from reference_files f where p_class = 'REMOVED_COPIES' and f.disposed_at is null and f.status = 'REMOVED' and f.removed_at < p_cutoff and not held(f.project_id)
  union all
  -- A person may have worked in any project, so any hold keeps every account. So does open work that still names them.
  select u.id from users u where p_class = 'USERS' and u.disposed_at is null and not u.active and u.disabled_at < p_cutoff
      and not exists (select 1 from legal_holds h where h.released_at is null)
      and not exists (select 1 from comments c where c.responsible_id = u.id and c.status not in ('CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED'))
      and not exists (select 1 from actions a join comments c on c.id = a.comment_id where a.assignee_id = u.id and a.state = 'OPEN' and c.status not in ('CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED'))
  union all
  select x.id from (
      select j.id from jobs j where j.status = 'DONE' and j.created_at < p_cutoff
      union all select n.id from notifications n where n.read_at < p_cutoff
      union all select l.id from alerts l where l.closed_at < p_cutoff) x
    where p_class = 'OPERATIONS' and not exists (select 1 from legal_holds h where h.released_at is null)
$$;

/* Daily, by the worker: one open proposal for each rule with something due, naming the records. A refused one is not made again for 30 days. */
create or replace function propose_dispositions() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r retention_rules%rowtype; v_ids int[]; v_cutoff timestamptz; v_open int := 0;
begin
  if app_user() is not null then raise exception 'only the platform itself proposes'; end if;
  for r in select * from retention_rules order by data_class loop
    v_cutoff := date_trunc('day', now()) - make_interval(months => coalesce(r.months, 0));
    select coalesce(array_agg(x.id order by x.id), '{}') into v_ids from due_records(r.data_class, v_cutoff) x where r.months is not null;
    if cardinality(v_ids) = 0 or exists (select 1 from dispositions where data_class = r.data_class and status = 'REJECTED' and decided_at > now() - interval '30 days') then
      update dispositions set status = 'LAPSED', decided_at = now() where data_class = r.data_class and status = 'PROPOSED';
    else
      insert into dispositions (data_class, cutoff, records, ids) values (r.data_class, v_cutoff, cardinality(v_ids), v_ids)
        on conflict (data_class) where status = 'PROPOSED' do update set cutoff = excluded.cutoff, records = excluded.records, ids = excluded.ids;
      v_open := v_open + 1;
    end if;
  end loop;
  return v_open;
end $$;

/* Approves and carries out in one step, or refuses. Returns DONE, REJECTED, SAME_PERSON, CHANGED or GONE. */
create or replace function decide_disposition(p_id int, p_approve boolean, p_reason text, p_ip text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare d dispositions%rowtype; r retention_rules%rowtype; v_ids int[]; gone constant text := '[Removed under the retention policy]';
begin
  if app_role() is null or app_role() not in ('ADMIN', 'PLATFORM_ADMIN') then raise exception 'only an administrator decides'; end if;
  select * into d from dispositions where id = p_id for update;
  if not found or d.status <> 'PROPOSED' then return 'GONE'; end if;
  select * into r from retention_rules where data_class = d.data_class for update;
  if not p_approve then
    update dispositions set status = 'REJECTED', decided_by = app_user(), decided_at = now(), reason = p_reason where id = p_id;
    insert into audit_log (user_id, entity, entity_id, action, new_value, ip) values (app_user(), 'disposition', p_id, 'REJECT', jsonb_build_object('data_class', d.data_class, 'reason', p_reason), p_ip);
    return 'REJECTED';
  end if;
  if r.updated_by = app_user() then return 'SAME_PERSON'; end if;
  lock table legal_holds in share mode; -- no hold can be placed in between
  lock table projects in share mode; -- and no project reopened
  select coalesce(array_agg(x.id order by x.id), '{}') into v_ids from due_records(d.data_class, d.cutoff) x;
  -- The same records that were proposed, or nothing: a different set of the same size is a change too.
  if d.ids is null or v_ids <> d.ids then
    update dispositions set records = cardinality(v_ids), ids = v_ids, status = case when cardinality(v_ids) = 0 then 'LAPSED' else status end where id = p_id;
    return 'CHANGED';
  end if;

  if d.data_class = 'ENDED_COMMENTS' then
    insert into files_to_remove (storage_key, disposition_id) select storage_key, p_id from evidence where comment_id = any (v_ids) and disposed_at is null;
    delete from pending_uploads where storage_key in (select storage_key from evidence where comment_id = any (v_ids));
    update evidence set disposed_at = now() where comment_id = any (v_ids) and disposed_at is null;
    update responses set body = gone where comment_id = any (v_ids);
    update response_feedback set remarks = gone where remarks <> '' and response_id in (select x.id from responses x where x.comment_id = any (v_ids));
    update clarifications set question = gone, answer = case when answer is null then null else gone end where comment_id = any (v_ids);
    update decisions set body = gone, rationale = gone where comment_id = any (v_ids);
    update actions set description = gone, note = case when note is null then null else gone end where comment_id = any (v_ids);
    update knowledge set problem = gone, resolution = gone, embedding = null, embedding_model = null where comment_id = any (v_ids);
    delete from notifications where comment_id = any (v_ids);
    update crs set snapshot = jsonb_set(snapshot, '{items}', (select jsonb_agg(case when (i->>'id')::int = any (v_ids)
        then i || jsonb_build_object('raw_text', gone, 'response', gone, 'location', null, 'clarifications', null, 'decisions', null, 'actions', null, 'evidence', null) else i end order by n)
        from jsonb_array_elements(snapshot->'items') with ordinality t (i, n)))
      where status = 'WITHDRAWN' and id in (select crs_id from crs_items where comment_id = any (v_ids));
    update ai_records set output = '{}', sources = keep_source_ids(sources), reason = gone, final_output = null, decision_reason = null, disposed_at = now() where comment_id = any (v_ids) and disposed_at is null;
    insert into audit_log (user_id, project_id, entity, entity_id, action, new_value, ip)
      select app_user(), c.project_id, 'comment', c.id, 'DISPOSE', jsonb_build_object('disposition', p_id, 'reason', p_reason), p_ip from comments c where c.id = any (v_ids) order by c.id;
    update comments set raw_text = gone, normalized_text = gone, location = null, governing_ref = null, proposed_resolution = null, embedding = null, embedding_model = null, disposed_at = now() where comments.id = any (v_ids);
  elsif d.data_class = 'AI_CONTENT' then
    update ai_records set output = '{}', sources = keep_source_ids(sources), reason = gone, final_output = null, decision_reason = null, disposed_at = now() where ai_records.id = any (v_ids);
  elsif d.data_class = 'REMOVED_COPIES' then
    insert into files_to_remove (storage_key, disposition_id) select storage_key, p_id from reference_files f where f.id = any (v_ids);
    delete from reference_chunks where file_id = any (v_ids);
    update reference_files set disposed_at = now() where reference_files.id = any (v_ids);
  elsif d.data_class = 'USERS' then
    delete from sessions where user_id = any (v_ids);
    delete from project_members where user_id = any (v_ids); -- a removed account can belong to no project
    update users set email = 'former-' || users.id || '@removed.invalid', name = 'Former user ' || users.id, password_hash = '', sso_subject = null, scim_id = null, disposed_at = now() where users.id = any (v_ids);
  else
    delete from jobs where status = 'DONE' and created_at < d.cutoff;
    delete from notifications where read_at < d.cutoff;
    delete from alerts where closed_at < d.cutoff;
  end if;
  update dispositions set status = 'DONE', decided_by = app_user(), decided_at = now(), reason = p_reason where id = p_id;
  insert into audit_log (user_id, entity, entity_id, action, new_value, ip) values (app_user(), 'disposition', p_id, 'APPROVE',
    jsonb_build_object('data_class', d.data_class, 'older_than', d.cutoff, 'months', r.months, 'records', d.records, 'reason', p_reason)
      || case when d.data_class = 'OPERATIONS' then '{}' else jsonb_build_object('ids', to_jsonb(v_ids)) end, p_ip);
  return 'DONE';
end $$;

-- ---- A reopen request is answered: by reopening, or declined with a reason (9.3)
alter table reopen_requests add column declined_by int references users, add column declined_at timestamptz, add column decline_reason text,
  add constraint declined_with_reason check ((declined_by is null) = (declined_at is null) and (declined_at is null) = (decline_reason is null));
grant update (declined_by, declined_at, decline_reason) on reopen_requests to ecp_app;

-- ---- Alerts that can close: removed evidence does not wait for the file store, and a closed project's failed reference needs nobody.
-- Also how old the last restored backup is (16.3): a backup that is made but never proven is not enough.
drop function worker_counts();
create function worker_counts() returns table (jobs_dead int, oldest_job_seconds int, reference_files_failed int, uploads_waiting int, connections int, max_connections int, backup_hours int, backup_proof_hours int, backup_proven boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select (select count(*)::int from jobs where status = 'DEAD'),
    (select coalesce(extract(epoch from now() - min(run_at)), 0)::int from jobs where status = 'QUEUED' and run_at <= now()),
    (select count(*)::int from reference_files f join projects p on p.id = f.project_id and p.status = 'ACTIVE' where f.status = 'FAILED'),
    (select count(*)::int from evidence where upload_state = 'PENDING' and disposed_at is null),
    (select count(*)::int from pg_stat_activity where datname = current_database()),
    current_setting('max_connections')::int,
    (select extract(epoch from now() - updated_at)::int / 3600 from settings where key = 'last_backup'), -- scripts/backup.sh; null: never
    -- Null value: no proof yet, waiting since then (scripts/backup.sh), so a proof that never works is noticed too.
    (select extract(epoch from now() - updated_at)::int / 3600 from settings where key = 'last_backup_proof'),
    (select value <> 'null'::jsonb from settings where key = 'last_backup_proof')
$$;
revoke execute on function worker_counts() from public;
grant execute on function worker_counts() to ecp_app;

create or replace function system_counts() returns table (users int, sessions int, comments int, audit_rows int, jobs_waiting int, jobs_dead int, oldest_job_seconds int, reference_files_failed int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(app_role(), '') not in ('ADMIN', 'PLATFORM_ADMIN') then raise exception 'not allowed'; end if;
  return query select (select count(*)::int from public.users u where u.active), (select count(*)::int from public.sessions s where s.expires_at > now()),
    (select count(*)::int from public.comments), (select count(*)::int from public.audit_log),
    (select count(*)::int from public.jobs j where j.status in ('QUEUED', 'RUNNING')), (select count(*)::int from public.jobs j where j.status = 'DEAD'),
    (select coalesce(extract(epoch from now() - min(j.created_at)), 0)::int from public.jobs j where j.status = 'QUEUED'),
    (select count(*)::int from public.reference_files f join public.projects p on p.id = f.project_id and p.status = 'ACTIVE' where f.status = 'FAILED');
end $$;

-- ---- EDMS: "Read it now" during a run is remembered, and a connector account that cannot run counts as failing at once
alter table edms_sync add column asked_at timestamptz;
create or replace function edms_counts(account text) returns table (edms_failing int) language sql stable security definer set search_path = public, pg_temp as
$$ select count(*)::int from edms_sync s join projects p on p.id = s.project_id and p.status = 'ACTIVE'
   where not exists (select 1 from users u where lower(u.email) = lower(account) and u.active and u.role in ('PROJECT_MANAGER', 'REVIEWER'))
     or (exists (select 1 from project_members m join users u on u.id = m.user_id where m.project_id = p.id and lower(u.email) = lower(account))
       and (s.attempts >= 3 or s.next_at < now() - interval '3 hours')) $$;

-- ---- Background work
/* A server that stopped between giving a job up and telling whoever waits leaves them waiting. The workers tell them here. */
create function settle_dead_jobs() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; k int;
begin
  if app_user() is not null then raise exception 'only the platform itself'; end if;
  update ai_requests r set status = 'FAILED', error = 'The assistant could not answer. Try again.', error_status = 503, finished_at = now()
    from jobs j where j.kind = 'AI_REQUEST' and j.status = 'DEAD' and j.target_id = r.id and r.status = 'QUEUED';
  get diagnostics n = row_count;
  update exports e set status = 'FAILED', error = 'The file could not be made. Try again.' from jobs j where j.kind = 'EXPORT' and j.status = 'DEAD' and j.target_id = e.id and e.status = 'QUEUED';
  get diagnostics k = row_count;
  n := n + k;
  update reference_files f set status = 'FAILED', message = left(coalesce(j.last_error, 'it could not be read'), 300)
    from jobs j where j.kind = 'INGEST_REFERENCE' and j.status = 'DEAD' and j.target_id = f.id and f.status = 'QUEUED';
  get diagnostics k = row_count;
  return n + k;
end $$;

/* Storing an accepted file and the search vector of a text are the platform's work, not a person's: they go on when the person who
   caused them has lost access. Only for the workers, which have no identity. */
create function pending_upload(p_evidence int) returns table (storage_key text, bytes bytea) language sql stable security definer set search_path = public, pg_temp as
$$ select e.storage_key, p.bytes from evidence e join pending_uploads p on p.storage_key = e.storage_key where e.id = p_evidence and e.disposed_at is null and app_user() is null $$;
create function upload_stored(p_evidence int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app_user() is not null then raise exception 'only the platform itself'; end if;
  update evidence set upload_state = 'STORED' where id = p_evidence and upload_state = 'PENDING' and disposed_at is null;
  delete from pending_uploads where storage_key = (select storage_key from evidence where id = p_evidence);
end $$;
create function text_to_embed(p_kind text, p_id int) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case p_kind when 'EMBED_COMMENT' then (select raw_text from comments where id = p_id and embedding is null and disposed_at is null)
    when 'EMBED_KNOWLEDGE' then (select problem from knowledge where id = p_id and embedding is null and state <> 'RETIRED') end
  where app_user() is null
$$;
create function save_embedding(p_kind text, p_id int, p_vector vector, p_model text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if app_user() is not null then raise exception 'only the platform itself'; end if;
  if p_kind = 'EMBED_COMMENT' then update comments set embedding = p_vector, embedding_model = p_model where id = p_id and embedding is null and disposed_at is null;
  elsif p_kind = 'EMBED_KNOWLEDGE' then update knowledge set embedding = p_vector, embedding_model = p_model where id = p_id and embedding is null and state <> 'RETIRED';
  end if;
end $$;

-- ---- A document that becomes limited takes its text out of exports already made (12.3)
create function expire_exports_of(p_project int) returns void language sql security definer set search_path = public, pg_temp as
$$ update exports set expires_at = least(expires_at, now()) where status = 'READY' and p_project = any (projects) and p_project = any (my_projects()) $$;

-- ---- Calls to the language model, kept for 30 days, so the figures of 16.1 are the same on every server
create table llm_calls (
  id    bigint generated always as identity primary key,
  at    timestamptz not null default now(),
  ms    int not null,
  ok    boolean not null,
  error text
);
create index on llm_calls (at);
grant select, insert, delete on llm_calls to ecp_app;
alter table llm_calls enable row level security;
create policy add on llm_calls for insert with check (app_user() is null);
create policy worker on llm_calls for delete using (app_user() is null);
create policy read on llm_calls for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));

-- ---- Accounts (12.1): a disabled account loses its projects, and a new role its rights in them. Enabling gives neither back.
create or replace function scim_save(p_id int, p_external text, p_email text, p_name text, p_role text, p_customer int, p_active boolean, p_hash text, p_ip text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare u users%rowtype; i int;
begin
  if app_user() is not null then raise exception 'only the identity provider provisions accounts'; end if;
  if p_id is null then
    if p_role not in ('ENGINEER', 'REVIEWER', 'PROJECT_MANAGER', 'CUSTOMER', 'AUDITOR') then raise exception 'not allowed: role' using errcode = '42501'; end if;
    insert into users (email, name, role, customer_id, active, password_hash, scim_id) values (p_email, p_name, p_role, p_customer, p_active, p_hash, p_external) returning id into i;
    insert into audit_log (entity, entity_id, action, new_value, ip) values ('user', i, 'SCIM_CREATE', jsonb_build_object('email', p_email, 'name', p_name, 'role', p_role, 'active', p_active), p_ip);
    return i;
  end if;
  select * into u from users where id = p_id for update;
  if not found then return null; end if;
  if u.role in ('ADMIN', 'PLATFORM_ADMIN') then
    if p_email <> u.email or p_name <> u.name or p_role <> u.role or (p_active and not u.active) then raise exception 'not allowed: administrator' using errcode = '42501'; end if;
    if not p_active and u.active then
      perform 1 from users where role = u.role and active for update; -- two at once must not leave none
      if not exists (select 1 from users x where x.role = u.role and x.active and x.id <> u.id) then raise exception 'not allowed: last administrator' using errcode = '42501'; end if;
    end if;
  elsif p_role not in ('ENGINEER', 'REVIEWER', 'PROJECT_MANAGER', 'CUSTOMER', 'AUDITOR') then raise exception 'not allowed: role' using errcode = '42501';
  end if;
  if (u.email, u.name, u.role, u.customer_id, u.active, u.scim_id) is distinct from (p_email, p_name, p_role, p_customer, p_active, p_external) then
    update users set email = p_email, name = p_name, role = p_role, customer_id = p_customer, active = p_active, scim_id = p_external where id = p_id;
    if not p_active then delete from sessions where user_id = p_id; end if;
    insert into audit_log (entity, entity_id, action, old_value, new_value, ip) values ('user', p_id, case when u.active and not p_active then 'SCIM_DISABLE' when p_active and not u.active then 'SCIM_ENABLE' else 'SCIM_UPDATE' end,
      jsonb_build_object('email', u.email, 'name', u.name, 'role', u.role, 'active', u.active), jsonb_build_object('email', p_email, 'name', p_name, 'role', p_role, 'active', p_active), p_ip);
    if not p_active and u.active then
      insert into audit_log (project_id, entity, entity_id, action, new_value, ip) select project_id, 'member', p_id, 'REMOVE',
        jsonb_build_object('reason', 'The account was disabled'), p_ip from project_members where user_id = p_id;
      delete from project_members where user_id = p_id;
    elsif p_role <> u.role then
      insert into audit_log (project_id, entity, entity_id, action, new_value, ip) select project_id, 'member', p_id, 'SAVE',
        jsonb_build_object('can_approve', false, 'can_close', false, 'reason', 'The role changed'), p_ip from project_members where user_id = p_id and (can_approve or can_close);
      update project_members set can_approve = false, can_close = false where user_id = p_id and (can_approve or can_close);
    end if;
  end if;
  return p_id;
end $$;

-- Accounts disabled before today lose their projects now, as they would from today on.
insert into audit_log (project_id, entity, entity_id, action, new_value)
  select m.project_id, 'member', m.user_id, 'REMOVE', '{"reason": "The account is disabled (migration 018)"}' from project_members m join users u on u.id = m.user_id where not u.active;
delete from project_members m using users u where u.id = m.user_id and not u.active;

revoke execute on function settle_dead_jobs(), pending_upload(int), upload_stored(int), text_to_embed(text, int), save_embedding(text, int, vector, text), expire_exports_of(int) from public;
grant execute on function settle_dead_jobs(), pending_upload(int), upload_stored(int), text_to_embed(text, int), save_embedding(text, int, vector, text), expire_exports_of(int) to ecp_app;
