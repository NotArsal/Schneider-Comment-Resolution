-- Retention rules, legal holds, approved disposal (21.2, 21.3, Table 16) and an archive of the audit trail that cannot be rewritten (14.5).
-- Nothing is ever removed by itself: a rule needs months, a proposal needs a second person, and a hold stops everything it covers.

alter table comments add column disposed_at timestamptz;
alter table evidence add column disposed_at timestamptz;
alter table ai_records add column disposed_at timestamptz;
alter table users add column disposed_at timestamptz, add check (disposed_at is null or not active);
alter table reference_files add column removed_at timestamptz, add column disposed_at timestamptz;
update reference_files f set removed_at = coalesce((select max(at) from audit_log a where a.entity = 'reference' and a.entity_id = f.id and a.action = 'REMOVE'), now()) where status = 'REMOVED';
create function note_removed() returns trigger language plpgsql as $$ begin new.removed_at := now(); return new; end $$;
create trigger reference_removed_at before update of status on reference_files for each row when (new.status = 'REMOVED' and old.status <> 'REMOVED') execute function note_removed();

-- What was taken out stays out: the row is a marker that the record existed.
create function disposed_stays() returns trigger language plpgsql as $$ begin raise exception 'this record was removed under the retention policy'; end $$;
create trigger comments_disposed before update on comments for each row when (old.disposed_at is not null) execute function disposed_stays();
create trigger evidence_disposed before update on evidence for each row when (old.disposed_at is not null) execute function disposed_stays();

-- ---- Rules: months after which a class may be removed. Null: kept. The durations are the organization's to set (21.2).
create table retention_rules (
  data_class text primary key,
  months     int check (months between 1 and 1200),
  reason     text not null default '',
  updated_by int references users,
  updated_at timestamptz not null default now()
);
insert into retention_rules (data_class) values ('ENDED_COMMENTS'), ('AI_CONTENT'), ('REMOVED_COPIES'), ('USERS'), ('OPERATIONS');

create table legal_holds (
  id             int generated always as identity primary key,
  project_id     int references projects,
  customer_id    int references customers, -- neither: everything
  reason         text not null,
  placed_by      int not null references users,
  placed_at      timestamptz not null default now(),
  released_by    int references users,
  released_at    timestamptz,
  release_reason text,
  check (project_id is null or customer_id is null),
  check ((released_at is null) = (released_by is null) and (released_at is null) = (release_reason is null))
);

create table dispositions (
  id          int generated always as identity primary key,
  data_class  text not null references retention_rules,
  cutoff      timestamptz not null,
  records     int not null,
  status      text not null default 'PROPOSED' check (status in ('PROPOSED', 'DONE', 'REJECTED', 'LAPSED')),
  proposed_at timestamptz not null default now(),
  decided_by  int references users,
  decided_at  timestamptz,
  reason      text
);
create unique index one_open_disposition on dispositions (data_class) where status = 'PROPOSED';

create table files_to_remove (
  storage_key    text primary key,
  disposition_id int not null references dispositions,
  at             timestamptz not null default now()
);

grant select on retention_rules, dispositions to ecp_app;
grant select, insert on legal_holds to ecp_app;
grant update (released_by, released_at, release_reason) on legal_holds to ecp_app;
grant select, delete on files_to_remove to ecp_app;
alter table retention_rules enable row level security;
alter table legal_holds enable row level security;
alter table dispositions enable row level security;
alter table files_to_remove enable row level security;
create policy read on retention_rules for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));
create policy read on dispositions for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));
create policy read on legal_holds for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));
create policy place on legal_holds for insert with check ((select app_role()) = 'ADMIN' and placed_by = app_user() and released_at is null);
create policy release on legal_holds for update using ((select app_role()) = 'ADMIN' and released_at is null) with check (released_by = app_user());
create policy worker on files_to_remove using (app_user() is null);

create function held(p_project int) returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from legal_holds h where h.released_at is null and (h.project_id = p_project
    or h.customer_id = (select customer_id from projects where id = p_project) or (h.project_id is null and h.customer_id is null)))
$$;
/* For the notice on a project's page. */
create function my_project_held(p_project int) returns boolean language sql stable security definer set search_path = public, pg_temp as
$$ select p_project = any (my_projects()) and held(p_project) $$;

-- What a rule covers today. Holds, records still in use and records other records depend on are left out (21.3).
create function due_records(p_class text, p_cutoff timestamptz) returns table (id int) language sql stable set search_path = public, pg_temp as $$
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
  -- A person may have worked in any project, so any hold keeps every account.
  select u.id from users u where p_class = 'USERS' and u.disposed_at is null and not u.active and u.disabled_at < p_cutoff
      and not exists (select 1 from legal_holds h where h.released_at is null)
  union all
  select x.id from (
      select j.id from jobs j where j.status = 'DONE' and j.created_at < p_cutoff
      union all select n.id from notifications n where n.read_at < p_cutoff
      union all select l.id from alerts l where l.closed_at < p_cutoff) x
    where p_class = 'OPERATIONS' and not exists (select 1 from legal_holds h where h.released_at is null)
$$;

/* Daily, by the worker: one open proposal for each rule with something due. A refused one is not made again for 30 days. */
create function propose_dispositions() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r retention_rules%rowtype; n int; v_cutoff timestamptz; v_open int := 0;
begin
  if app_user() is not null then raise exception 'only the platform itself proposes'; end if;
  for r in select * from retention_rules order by data_class loop
    v_cutoff := date_trunc('day', now()) - make_interval(months => coalesce(r.months, 0));
    select count(*) into n from due_records(r.data_class, v_cutoff) where r.months is not null;
    if n = 0 or exists (select 1 from dispositions where data_class = r.data_class and status = 'REJECTED' and decided_at > now() - interval '30 days') then
      update dispositions set status = 'LAPSED', decided_at = now() where data_class = r.data_class and status = 'PROPOSED';
    else
      insert into dispositions (data_class, cutoff, records) values (r.data_class, v_cutoff, n)
        on conflict (data_class) where status = 'PROPOSED' do update set cutoff = excluded.cutoff, records = excluded.records;
      v_open := v_open + 1;
    end if;
  end loop;
  return v_open;
end $$;

/* A changed rule takes back what the old one proposed. */
create function set_retention(p_class text, p_months int, p_reason text) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old int;
begin
  if app_role() is distinct from 'ADMIN' then raise exception 'only an administrator sets retention'; end if;
  select months into v_old from retention_rules where data_class = p_class for update;
  if not found then raise exception 'not found'; end if;
  update retention_rules set months = p_months, reason = p_reason, updated_by = app_user(), updated_at = now() where data_class = p_class;
  update dispositions set status = 'LAPSED', decided_at = now() where data_class = p_class and status = 'PROPOSED';
  return v_old;
end $$;

/* Approves and carries out in one step, or refuses. Returns DONE, REJECTED, SAME_PERSON, CHANGED or GONE. */
create function decide_disposition(p_id int, p_approve boolean, p_reason text, p_ip text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare d dispositions%rowtype; r retention_rules%rowtype; ids int[]; gone constant text := '[Removed under the retention policy]';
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
  select coalesce(array_agg(x.id order by x.id), '{}') into ids from due_records(d.data_class, d.cutoff) x;
  if cardinality(ids) <> d.records then
    update dispositions set records = cardinality(ids), status = case when cardinality(ids) = 0 then 'LAPSED' else status end where id = p_id;
    return 'CHANGED';
  end if;

  if d.data_class = 'ENDED_COMMENTS' then
    insert into files_to_remove (storage_key, disposition_id) select storage_key, p_id from evidence where comment_id = any (ids) and disposed_at is null;
    delete from pending_uploads where storage_key in (select storage_key from evidence where comment_id = any (ids));
    update evidence set disposed_at = now() where comment_id = any (ids) and disposed_at is null;
    update responses set body = gone where comment_id = any (ids);
    update response_feedback set remarks = gone where remarks <> '' and response_id in (select x.id from responses x where x.comment_id = any (ids));
    update clarifications set question = gone, answer = case when answer is null then null else gone end where comment_id = any (ids);
    update decisions set body = gone, rationale = gone where comment_id = any (ids);
    update actions set description = gone, note = case when note is null then null else gone end where comment_id = any (ids);
    update knowledge set problem = gone, resolution = gone, embedding = null, embedding_model = null where comment_id = any (ids);
    delete from notifications where comment_id = any (ids);
    update crs set snapshot = jsonb_set(snapshot, '{items}', (select jsonb_agg(case when (i->>'id')::int = any (ids)
        then i || jsonb_build_object('raw_text', gone, 'response', gone, 'location', null, 'clarifications', null, 'decisions', null, 'actions', null, 'evidence', null) else i end order by n)
        from jsonb_array_elements(snapshot->'items') with ordinality t (i, n)))
      where status = 'WITHDRAWN' and id in (select crs_id from crs_items where comment_id = any (ids));
    update ai_records set output = '{}', sources = keep_source_ids(sources), reason = gone, final_output = null, decision_reason = null, disposed_at = now() where comment_id = any (ids) and disposed_at is null;
    insert into audit_log (user_id, project_id, entity, entity_id, action, new_value, ip)
      select app_user(), c.project_id, 'comment', c.id, 'DISPOSE', jsonb_build_object('disposition', p_id, 'reason', p_reason), p_ip from comments c where c.id = any (ids) order by c.id;
    update comments set raw_text = gone, normalized_text = gone, location = null, governing_ref = null, proposed_resolution = null, embedding = null, embedding_model = null, disposed_at = now() where comments.id = any (ids);
  elsif d.data_class = 'AI_CONTENT' then
    update ai_records set output = '{}', sources = keep_source_ids(sources), reason = gone, final_output = null, decision_reason = null, disposed_at = now() where ai_records.id = any (ids);
  elsif d.data_class = 'REMOVED_COPIES' then
    insert into files_to_remove (storage_key, disposition_id) select storage_key, p_id from reference_files f where f.id = any (ids);
    delete from reference_chunks where file_id = any (ids);
    update reference_files set disposed_at = now() where reference_files.id = any (ids);
  elsif d.data_class = 'USERS' then
    delete from sessions where user_id = any (ids);
    update users set email = 'former-' || users.id || '@removed.invalid', name = 'Former user ' || users.id, password_hash = '', sso_subject = null, scim_id = null, disposed_at = now() where users.id = any (ids);
  else
    delete from jobs where status = 'DONE' and created_at < d.cutoff;
    delete from notifications where read_at < d.cutoff;
    delete from alerts where closed_at < d.cutoff;
  end if;
  update dispositions set status = 'DONE', decided_by = app_user(), decided_at = now(), reason = p_reason where id = p_id;
  insert into audit_log (user_id, entity, entity_id, action, new_value, ip) values (app_user(), 'disposition', p_id, 'APPROVE',
    jsonb_build_object('data_class', d.data_class, 'older_than', d.cutoff, 'months', r.months, 'records', d.records, 'reason', p_reason)
      || case when d.data_class = 'OPERATIONS' then '{}' else jsonb_build_object('ids', to_jsonb(ids)) end, p_ip);
  return 'DONE';
end $$;

/* Which earlier cases a suggestion used stays countable; what they said does not. */
create function keep_source_ids(p jsonb) returns jsonb language sql immutable as
$$ select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('knowledge_id', s->'knowledge_id', 'chunk_id', s->'chunk_id'))), '[]') from jsonb_array_elements(p) s $$;

-- ---- Audit archive: files of audit entries, each holding the fingerprint of the one before (14.5)
create table audit_archives (
  id              int generated always as identity primary key,
  from_id         int not null,
  to_id           int not null,
  entries         int not null,
  sha256          text not null,
  previous_sha256 text,
  storage_key     text not null unique,
  created_at      timestamptz not null default now(),
  verified_at     timestamptz,
  problem         text, -- what the last verification found wrong
  check (from_id <= to_id)
);
create unique index one_archive_chain on audit_archives (coalesce(previous_sha256, '')); -- two can never follow the same one
grant select, insert on audit_archives to ecp_app;
grant update (verified_at, problem) on audit_archives to ecp_app;
alter table audit_archives enable row level security;
create policy worker on audit_archives using (app_user() is null);
create policy read on audit_archives for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));

/* Audit entries as text, for the worker that archives them: it has no identity, and a person gets nothing here. */
create function audit_entries(p_after int, p_to int, p_limit int) returns table (id int, entry text)
language sql stable security definer set search_path = public, pg_temp set timezone = 'UTC' as $$
  select a.id, to_jsonb(a)::text from audit_log a where app_user() is null and a.id > p_after and (p_to is null or a.id <= p_to)
    -- Ids are given before a change is saved, so the newest minutes wait until nothing can still appear among them.
    and (p_to is not null or a.id < coalesce((select min(y.id) from audit_log y where y.at >= now() - interval '10 minutes'), 2147483647)) order by a.id limit p_limit
$$;

/* Counts only, for the worker's checks. */
create function governance_counts() returns table (audit_unarchived_hours int, audit_archives_bad int, dispositions_open int, files_to_remove int)
language sql stable security definer set search_path = public, pg_temp as $$
  select (select extract(epoch from now() - min(a.at))::int / 3600 from audit_log a where a.id > coalesce((select max(to_id) from audit_archives), 0)),
    (select count(*)::int from audit_archives where problem is not null),
    (select count(*)::int from dispositions where status = 'PROPOSED'),
    (select count(*)::int from files_to_remove)
$$;

revoke execute on function held(int), due_records(text, timestamptz), my_project_held(int), propose_dispositions(), set_retention(text, int, text), decide_disposition(int, boolean, text, text), audit_entries(int, int, int), governance_counts() from public;
grant execute on function my_project_held(int), propose_dispositions(), set_retention(text, int, text), decide_disposition(int, boolean, text, text), audit_entries(int, int, int), governance_counts() to ecp_app;
