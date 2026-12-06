-- Automatic provisioning and de-provisioning by the identity provider (12.1, SCIM 2.0), and since when an account is disabled.
alter table users add column scim_id text unique, add column disabled_at timestamptz;
update users u set disabled_at = coalesce((select max(at) from audit_log a where a.entity = 'user' and a.entity_id = u.id and a.action = 'DISABLE'), now()) where not active;

create function note_disabled() returns trigger language plpgsql as $$
begin
  new.disabled_at := case when new.active then null else now() end;
  return new;
end $$;
create trigger users_disabled before update of active on users for each row when (old.active is distinct from new.active) execute function note_disabled();

-- Called without a signed-in person, after lib/scim.ts has checked the provider's token. It makes no administrators, and of an
-- administrator it can only end the account, never the last one of its kind.
create function scim_save(p_id int, p_external text, p_email text, p_name text, p_role text, p_customer int, p_active boolean, p_hash text, p_ip text) returns int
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
  end if;
  return p_id;
end $$;
revoke execute on function scim_save(int, text, text, text, text, int, boolean, text, text) from public;
grant execute on function scim_save(int, text, text, text, text, int, boolean, text, text) to ecp_app;
