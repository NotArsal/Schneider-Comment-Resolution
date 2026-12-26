-- Generic CRS Excel Template Mapper & Round-Trip Engine (Obs. #5).
-- Idempotent for both fresh installs and upgrades from existing schemas with data present.

create table if not exists template_mappings (
  id                         int generated always as identity primary key,
  project_id                 int not null references projects,
  name                       text not null check (length(btrim(name)) > 0),
  customer_name              text not null default '',
  sheet_name                 text not null check (length(btrim(sheet_name)) > 0),
  header_row_start           int not null check (header_row_start >= 1),
  header_row_end             int not null check (header_row_end >= header_row_start),
  data_start_row             int not null check (data_start_row > header_row_end),
  column_map_json            jsonb not null default '{}'::jsonb check (jsonb_typeof(column_map_json) = 'object'),
  revision_sheet_config_json jsonb check (revision_sheet_config_json is null or jsonb_typeof(revision_sheet_config_json) = 'object'),
  template_file_name         text not null check (length(btrim(template_file_name)) > 0),
  template_storage_key       text not null unique,
  template_size              int not null check (template_size > 0),
  template_sha256            text not null,
  created_by                 int not null references users,
  created_at                 timestamptz not null default now(),
  updated_by                 int references users,
  updated_at                 timestamptz not null default now()
);

create index if not exists template_mappings_project_idx on template_mappings (project_id);
create index if not exists template_mappings_customer_idx on template_mappings (project_id, lower(btrim(customer_name)));

-- Grants to ecp_app (no blanket UPDATE or DELETE)
grant select, insert, delete on template_mappings to ecp_app;
grant update (
  name, customer_name, sheet_name,
  header_row_start, header_row_end, data_start_row,
  column_map_json, revision_sheet_config_json,
  template_file_name, template_storage_key, template_size, template_sha256,
  updated_by, updated_at
) on template_mappings to ecp_app;

-- Row-level security (idempotent creation)
alter table template_mappings enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'template_mappings' and policyname = 'read') then
    create policy read on template_mappings for select
      using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'template_mappings' and policyname = 'add') then
    create policy add on template_mappings for insert
      with check ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'template_mappings' and policyname = 'change') then
    create policy change on template_mappings for update
      using ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]))
      with check ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'template_mappings' and policyname = 'remove') then
    create policy remove on template_mappings for delete
      using ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;
end $$;
