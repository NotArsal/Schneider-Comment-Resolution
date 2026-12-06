-- Escalation to the project manager, each project's own severity and priority rules, and two measures of 17.6.

-- ---- Escalations (Table 2: the project manager manages them). By a person with a reason, or by the system when work stays overdue.
create table escalations (
  id         int generated always as identity primary key,
  comment_id int not null references comments,
  action_id  int references actions,  -- the late action, when it is not the comment itself
  due_date   date,                    -- only the system's own: a new date that passes is escalated again
  raised_by  int references users,    -- null: the system
  reason     text not null,
  raised_at  timestamptz not null default now(),
  handled_by int references users,
  handled_at timestamptz,
  note       text,
  check ((raised_by is null) = (due_date is not null)),
  check ((handled_by is null) = (handled_at is null) and (handled_by is null) = (note is null))
);
create index on escalations (comment_id);
create unique index escalated_once on escalations (comment_id, coalesce(action_id, 0), due_date) where raised_by is null;
create unique index one_open_by_hand on escalations (comment_id) where raised_by is not null and handled_at is null;
grant select, insert on escalations to ecp_app;
grant update (handled_by, handled_at, note) on escalations to ecp_app;
alter table escalations enable row level security;
create policy read on escalations for select using ((select app_role()) <> 'CUSTOMER' and exists (select 1 from comments c where c.id = comment_id));
create policy add on escalations for insert with check ((select app_role()) in ('ENGINEER', 'REVIEWER') and raised_by = app_user() and handled_by is null
  and exists (select 1 from comments c where c.id = comment_id));
-- Handled once, by a project manager in their own name.
create policy handle on escalations for update using ((select app_role()) = 'PROJECT_MANAGER' and handled_by is null and exists (select 1 from comments c where c.id = comment_id))
  with check (handled_by = app_user());

-- Work that has an owner and is still not done p_days after its due date. Work without an owner is the project manager's already.
-- Nothing is recorded while there is nobody to tell, so it is escalated once there is.
create function escalate_overdue(p_days int, p_ended text[]) returns int language sql security definer set search_path = public, pg_temp as $$
  with late as (
    select c.id as comment_id, null::int as action_id, c.project_id, c.due_date, c.responsible_id as owner
      from comments c join projects p on p.id = c.project_id and p.status = 'ACTIVE'
      where c.due_date < current_date and c.due_date <= current_date - p_days and c.status <> all (p_ended) and c.responsible_id is not null
    union all
    select c.id, a.id, c.project_id, a.due_date, a.assignee_id
      from actions a join comments c on c.id = a.comment_id and c.status <> all (p_ended) join projects p on p.id = c.project_id and p.status = 'ACTIVE'
      where a.state = 'OPEN' and a.due_date < current_date and a.due_date <= current_date - p_days
  ), managers as (
    select m.project_id, u.id from project_members m join users u on u.id = m.user_id and u.active and u.role = 'PROJECT_MANAGER'
  ), fresh as (
    insert into escalations (comment_id, action_id, due_date, reason)
      select l.comment_id, l.action_id, l.due_date, (case when l.action_id is null then 'The comment was' else 'An action was' end) || ' due ' || l.due_date || ' and is not done'
      from late l where exists (select 1 from managers m where m.project_id = l.project_id and m.id <> l.owner)
      on conflict do nothing returning *
  ), told as (
    insert into notifications (user_id, project_id, comment_id, link, message)
      select m.id, l.project_id, f.comment_id, '/comments/' || f.comment_id, 'CMT-' || lpad(f.comment_id::text, 5, '0') || ': escalated to you. ' || f.reason
      from fresh f join late l on l.comment_id = f.comment_id and l.action_id is not distinct from f.action_id join managers m on m.project_id = l.project_id and m.id <> l.owner
  ), noted as (
    insert into audit_log (project_id, entity, entity_id, action, new_value)
      select l.project_id, 'escalation', f.id, 'RAISE', jsonb_build_object('comment_id', f.comment_id, 'action_id', f.action_id, 'due_date', f.due_date, 'reason', f.reason)
      from fresh f join late l on l.comment_id = f.comment_id and l.action_id is not distinct from f.action_id
  ) select count(*)::int from fresh
$$;
revoke execute on function escalate_overdue(int, text[]) from public;
grant execute on function escalate_overdue(int, text[]) to ecp_app;

-- ---- A project's own rules for the suggested severity and priority (Table 7). Null: the general rules in lib/text.ts.
create function criteria_valid(c jsonb) returns boolean language sql immutable as $$
  select c is null or (
    jsonb_typeof(c->'critical') = 'array' and jsonb_typeof(c->'major') = 'array'
    and not jsonb_path_exists(c, 'strict $.critical[*] ? (@.type() != "string")', '{}', true) and not jsonb_path_exists(c, 'strict $.major[*] ? (@.type() != "string")', '{}', true)
    and jsonb_typeof(c->'days'->'urgent') = 'number' and jsonb_typeof(c->'days'->'high') = 'number' and jsonb_typeof(c->'days'->'medium') = 'number'
    and (c->'days'->>'urgent')::numeric between 0 and (c->'days'->>'high')::numeric and (c->'days'->>'high')::numeric <= (c->'days'->>'medium')::numeric
    and c->'atLeast'->>'critical' in ('LOW', 'MEDIUM', 'HIGH', 'URGENT') and c->'atLeast'->>'major' in ('LOW', 'MEDIUM', 'HIGH', 'URGENT'))
$$;
alter table projects add column criteria jsonb;
alter table projects add check (criteria_valid(criteria) is true);
grant update (criteria) on projects to ecp_app;

-- ---- Ingestion success (17.6): one row for each file the platform took in, refused as not valid, or failed on
create table ingestions (
  id      int generated always as identity primary key,
  at      timestamptz not null default now(),
  kind    text not null check (kind in ('EXCEL', 'PDF', 'REGISTER', 'REFERENCE')),
  outcome text not null check (outcome in ('READ', 'REJECTED', 'FAILED'))
);
create index on ingestions (at);
grant select, insert on ingestions to ecp_app;
alter table ingestions enable row level security;
create policy add on ingestions for insert with check (true);
create policy read on ingestions for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));

-- ---- Availability (17.6): the minutes of each day (UTC) in which a web server was running and reached the database
create table uptime (
  day      date primary key,
  minutes  int not null default 1,
  first_at timestamptz not null default now(),
  last_at  timestamptz not null default now()
);
grant select, insert on uptime to ecp_app;
grant update (minutes, last_at) on uptime to ecp_app;
alter table uptime enable row level security;
create policy server on uptime using (app_user() is null);
create policy read on uptime for select using ((select app_role()) in ('ADMIN', 'PLATFORM_ADMIN'));
