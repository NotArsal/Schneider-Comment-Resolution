-- Guards for the implicit state machines: withdrawn sheets and decisions, items only on draft sheets,
-- comment status moves checked by the database, and two narrow functions that act on rows a person cannot see.

-- A sheet nobody will publish, and a decision its author takes back, are withdrawn rather than left waiting.
alter table crs drop constraint crs_status_check, add constraint crs_status_check check (status in ('DRAFT','REVIEW','APPROVED','PUBLISHED','WITHDRAWN'));
alter table decisions drop constraint decisions_state_check, add constraint decisions_state_check check (state in ('PENDING','APPROVED','REJECTED','WITHDRAWN'));

-- Published and withdrawn versions are final.
create or replace function forbid_published_crs_change() returns trigger language plpgsql as $$
begin
  if old.status in ('PUBLISHED', 'WITHDRAWN') then
    raise exception 'Published or withdrawn CRS versions cannot be changed';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

-- What a sheet contains is fixed when it is generated.
create function crs_items_only_in_draft() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from crs where id = new.crs_id and status = 'DRAFT') then
    raise exception 'Items can be added only to a draft CRS';
  end if;
  return new;
end $$;
create trigger crs_items_draft_only before insert on crs_items for each row execute function crs_items_only_in_draft();

-- The allowed comment status moves. db/setup.ts fills this from RULES in lib/workflow.ts on every setup and migrate.
create table workflow_transitions (
  from_status text not null,
  to_status   text not null,
  primary key (from_status, to_status)
);
grant select on workflow_transitions to ecp_app;
alter table workflow_transitions enable row level security;
create policy read on workflow_transitions for select using (true);

create function check_status_move() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from workflow_transitions where from_status = old.status and to_status = new.status) then
    raise exception 'A comment cannot move from % to %', old.status, new.status;
  end if;
  return new;
end $$;
create trigger comments_status_moves before update of status on comments for each row
  when (old.status is distinct from new.status) execute function check_status_move();

-- A background job that gives up marks its file failed, even when the person who queued it has lost access since.
create function fail_reference(p_file int, p_why text) returns void language sql security definer set search_path = public, pg_temp as
$$ update reference_files set status = 'FAILED', message = left(p_why, 300) where id = p_file and status = 'QUEUED' $$;
revoke execute on function fail_reference(int, text) from public;
grant execute on function fail_reference(int, text) to ecp_app;

-- An administrator unties an account from its single sign-on identity, so the next sign-in links it again.
create function unlink_sso(p_user int) returns void language sql security definer set search_path = public, pg_temp as
$$ update users set sso_subject = null where id = p_user and p_user is distinct from app_user() and app_role() = 'ADMIN' $$;
revoke execute on function unlink_sso(int) from public;
grant execute on function unlink_sso(int) to ecp_app;
