-- Single sign-on (12.1). An account is tied to the identity provider's permanent identifier at its first sign-in, once.
alter table users add column sso_subject text unique;

create function link_sso(p_user int, p_subject text) returns void language sql security definer set search_path = public, pg_temp as
$$ update users set sso_subject = p_subject where id = p_user and sso_subject is null and active $$;
revoke execute on function link_sso(int, text) from public;
grant execute on function link_sso(int, text) to ecp_app;

-- Signing in happens before anyone is identified, so these two entries may be written without a user.
drop policy add on audit_log;
create policy add on audit_log for insert with check (
  (user_id = app_user() and (project_id is null or project_id = any ((select my_projects())::int[]) or (select app_role()) = 'ADMIN'))
  or (app_user() is null and project_id is null and entity = 'user' and (action = 'LOGIN_FAILED' and user_id is null or action in ('LOGIN', 'SSO_LOGIN') and user_id = entity_id)));
