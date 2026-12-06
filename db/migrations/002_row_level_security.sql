-- Row-level security (12.3). The app sets app.user_id at the start of every transaction (lib/db.ts).
-- Without it nothing is visible, so a query that forgets to say who is asking returns no rows.
-- These rules repeat the checks in lib/access.ts on purpose: either layer alone keeps projects apart.

create function app_user() returns int language sql stable as
$$ select nullif(current_setting('app.user_id', true), '')::int $$;

create function app_role() returns text language sql stable security definer set search_path = public, pg_temp as
$$ select role from users where id = app_user() and active $$;

create function my_projects() returns int[] language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(array_agg(m.project_id), '{}') from project_members m
  join users u on u.id = m.user_id join projects p on p.id = m.project_id
  where m.user_id = app_user() and u.active and u.role <> 'PLATFORM_ADMIN' and (u.customer_id is null or u.customer_id = p.customer_id)
$$;

-- A new project has no members yet, so nobody could insert it and see it. This creates both rows together.
create function create_project(p_customer int, p_code text, p_name text, p_description text) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare new_id int;
begin
  if app_role() is distinct from 'PROJECT_MANAGER' then raise exception 'only a project manager can create a project'; end if;
  insert into projects (customer_id, code, name, description, created_by) values (p_customer, p_code, p_name, p_description, app_user()) returning id into new_id;
  insert into project_members (project_id, user_id) values (new_id, app_user());
  return new_id;
end $$;

-- Counts only, for the status page: administrators see how much there is, not what it says.
create function system_counts() returns table (users int, sessions int, comments int, audit_rows int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if coalesce(app_role(), '') not in ('ADMIN', 'PLATFORM_ADMIN') then raise exception 'not allowed'; end if;
  return query select (select count(*)::int from public.users u where u.active), (select count(*)::int from public.sessions s where s.expires_at > now()),
    (select count(*)::int from public.comments), (select count(*)::int from public.audit_log);
end $$;

revoke execute on function app_role(), my_projects(), create_project(int, text, text, text), system_counts() from public;
grant execute on function app_role(), my_projects(), create_project(int, text, text, text), system_counts() to ecp_app;
revoke insert on projects from ecp_app;

-- Users: everyone may read names; only an administrator may create or change an account, and not their own.
alter table users enable row level security;
create policy read on users for select using (true);
create policy add on users for insert with check (app_role() = 'ADMIN');
create policy change on users for update using (app_role() = 'ADMIN') with check (id <> app_user());

alter table projects enable row level security;
create policy read on projects for select using (id = any ((select my_projects())::int[]) or (select app_role()) = 'ADMIN');
create policy change on projects for update using (id = any ((select my_projects())::int[]));

alter table project_members enable row level security;
create policy read on project_members for select using (project_id = any ((select my_projects())::int[]) or (select app_role()) = 'ADMIN');
create policy add on project_members for insert with check (app_role() = 'ADMIN' and user_id <> app_user());
create policy change on project_members for update using (app_role() = 'ADMIN') with check (user_id <> app_user());
create policy remove on project_members for delete using (app_role() = 'ADMIN' and user_id <> app_user());

-- Project-level records
do $$ declare t text; begin
  foreach t in array array['documents', 'comments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy mine on %I using (project_id = any ((select my_projects())::int[]))', t);
  end loop;
end $$;

alter table revisions enable row level security;
create policy mine on revisions using (exists (select 1 from documents d where d.id = document_id));

-- Records a customer may see for their own comments
do $$ declare t text; begin
  foreach t in array array['clarifications', 'closures'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy mine on %I using (exists (select 1 from comments c where c.id = comment_id))', t);
  end loop;
end $$;

alter table responses enable row level security;
create policy mine on responses using (exists (select 1 from comments c where c.id = comment_id) and ((select app_role()) <> 'CUSTOMER' or state = 'APPROVED'));
alter table response_feedback enable row level security;
create policy mine on response_feedback using (exists (select 1 from responses r where r.id = response_id));

-- Internal records: hidden from customers. Anyone in the project may add history (a customer creating a comment does).
do $$ declare t text; begin
  foreach t in array array['decisions', 'actions', 'evidence', 'approvals', 'ai_records', 'reopen_requests', 'status_history'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy mine on %I using ((select app_role()) <> ''CUSTOMER'' and exists (select 1 from comments c where c.id = comment_id))
      with check (exists (select 1 from comments c where c.id = comment_id))', t);
  end loop;
end $$;

alter table knowledge enable row level security;
create policy mine on knowledge using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]));

alter table crs enable row level security;
create policy mine on crs using (project_id = any ((select my_projects())::int[]) and ((select app_role()) <> 'CUSTOMER' or status = 'PUBLISHED'));
alter table crs_items enable row level security;
create policy mine on crs_items using (exists (select 1 from crs where crs.id = crs_id));

-- Audit: nobody can write an entry in someone else's name.
alter table audit_log enable row level security;
create policy read on audit_log for select using (
  (project_id = any ((select my_projects())::int[]) and (select app_role()) in ('AUDITOR', 'PROJECT_MANAGER', 'ADMIN'))
  or (project_id is null and (select app_role()) = 'ADMIN'));
create policy add on audit_log for insert with check (
  (user_id = app_user() and (project_id is null or project_id = any ((select my_projects())::int[]) or (select app_role()) = 'ADMIN'))
  or (app_user() is null and project_id is null and entity = 'user' and (action = 'LOGIN_FAILED' and user_id is null or action = 'LOGIN' and user_id = entity_id)));
