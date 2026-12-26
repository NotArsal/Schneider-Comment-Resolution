-- Generic Requirement Traceability & Conflict Engine (Obs. #4).
-- Idempotent for both fresh installs and upgrades from existing schemas with data present.

-- ---- Configurable per-project document categories & precedence ranks (lower rank = higher precedence).
-- Nothing is hardcoded in application code; each project defines its own categories and ordering.
create table if not exists project_doc_categories (
  id              int generated always as identity primary key,
  project_id      int not null references projects,
  doc_category    text not null check (length(btrim(doc_category)) > 0),
  precedence_rank int not null check (precedence_rank >= 0),
  updated_by      int references users,
  updated_at      timestamptz not null default now(),
  unique (project_id, doc_category)
);
create unique index if not exists project_doc_categories_proj_cat_ci
  on project_doc_categories (project_id, lower(btrim(doc_category)));

-- Optional document-level category label and explicit precedence_rank override.
-- Existing documents retain null values with no data loss.
alter table documents
  add column if not exists doc_category text,
  add column if not exists precedence_rank int;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'documents_precedence_rank_check') then
    alter table documents add constraint documents_precedence_rank_check check (precedence_rank is null or precedence_rank >= 0);
  end if;
end $$;

-- ---- Extracted clause/section numbers & requirement IDs linked to ingested reference documents.
create table if not exists extracted_references (
  id             int generated always as identity primary key,
  project_id     int not null references projects,
  document_id    int not null references documents,
  revision_id    int not null references revisions,
  file_id        int not null references reference_files,
  chunk_id       int references reference_chunks,
  kind           text not null check (kind in ('clause', 'requirement_id')),
  raw_ref        text not null check (length(btrim(raw_ref)) > 0),
  normalized_ref text not null check (length(btrim(normalized_ref)) > 0),
  page           int not null check (page >= 1),
  excerpt        text not null default '',
  created_at     timestamptz not null default now(),
  unique (file_id, page, kind, normalized_ref)
);
create index if not exists extracted_references_proj_rev_idx on extracted_references (project_id, revision_id);
create index if not exists extracted_references_doc_norm_idx on extracted_references (document_id, normalized_ref);
create index if not exists extracted_references_file_idx on extracted_references (file_id);

-- ---- Conflict assessments with precedence status, citations, human decision, and CRS links.
create table if not exists conflict_assessments (
  id                    int generated always as identity primary key,
  project_id            int not null references projects,
  unit                  text not null check (length(btrim(unit)) > 0),
  doc_a_id              int not null references documents,
  rev_a_id              int not null references revisions,
  chunk_a_id            int references reference_chunks,
  doc_a_category        text,
  doc_a_precedence_rank int,
  ref_a_page            int check (ref_a_page is null or ref_a_page >= 1),
  ref_a_clause          text,
  ref_a_req_id          text,
  values_a              jsonb not null default '[]'::jsonb,
  excerpt_a             text not null default '',
  doc_b_id              int not null references documents,
  rev_b_id              int not null references revisions,
  chunk_b_id            int references reference_chunks,
  doc_b_category        text,
  doc_b_precedence_rank int,
  ref_b_page            int check (ref_b_page is null or ref_b_page >= 1),
  ref_b_clause          text,
  ref_b_req_id          text,
  values_b              jsonb not null default '[]'::jsonb,
  excerpt_b             text not null default '',
  precedence_status     text not null check (precedence_status in ('superseded', 'ambiguous_equal_rank')),
  winning_doc_id        int references documents,
  superseded_doc_id     int references documents,
  status                text not null default 'pending' check (status in ('pending', 'accepted', 'modified', 'rejected')),
  resolution_note       text,
  resolved_value        text,
  target_crs_id         int references crs,
  target_comment_id     int references comments,
  target_crs_field      text,
  decided_by            int references users,
  decided_at            timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (doc_a_id < doc_b_id),
  check ((precedence_status = 'superseded') = (winning_doc_id is not null and superseded_doc_id is not null)),
  check ((status = 'pending') = (decided_by is null and decided_at is null))
);
create unique index if not exists conflict_assessments_unique_pair
  on conflict_assessments (project_id, rev_a_id, rev_b_id, coalesce(chunk_a_id, 0), coalesce(chunk_b_id, 0), unit);
create index if not exists conflict_assessments_proj_status_idx on conflict_assessments (project_id, status);
create index if not exists conflict_assessments_target_crs_idx on conflict_assessments (target_crs_id) where target_crs_id is not null;

-- ---- Narrow security-definer helper to update approved traceability fields inside a non-published CRS snapshot.
create or replace function apply_conflict_to_crs(
  p_crs_id        int,
  p_comment_id    int,
  p_field         text,
  p_value         text,
  p_assessment_id int
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s crs%rowtype;
  v_items jsonb;
  v_updated jsonb;
  v_found boolean := false;
begin
  if coalesce(app_role(), '') not in ('REVIEWER', 'PROJECT_MANAGER') then
    raise exception 'not allowed to update CRS from conflict assessment' using errcode = '42501';
  end if;
  if p_field not in ('governing_ref', 'conflict_resolution', 'reference_clause', 'reference_page', 'location') then
    raise exception 'unsupported CRS target field: %', p_field using errcode = '22023';
  end if;

  select * into s from crs where id = p_crs_id and project_id = any (my_projects()) for update;
  if not found then
    raise exception 'CRS not found' using errcode = 'P0002';
  end if;
  if s.status = 'PUBLISHED' then
    raise exception 'Published CRS versions cannot be changed' using errcode = '22023';
  end if;

  if p_comment_id is not null then
    select coalesce(jsonb_agg(
      case
        when (item->>'id') = p_comment_id::text then
          item || jsonb_build_object(
            p_field, p_value,
            'conflict_assessment_id', p_assessment_id
          )
        else item
      end order by idx
    ), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(coalesce(s.snapshot->'items', '[]'::jsonb)) with ordinality as t(item, idx);

    select exists (
      select 1 from jsonb_array_elements(coalesce(s.snapshot->'items', '[]'::jsonb)) as t(item)
      where (item->>'id') = p_comment_id::text
    ) into v_found;
    if not v_found then
      raise exception 'Comment % is not part of CRS %', p_comment_id, p_crs_id using errcode = 'P0002';
    end if;

    v_updated := jsonb_set(s.snapshot, '{items}', v_items, true);
  else
    v_updated := jsonb_set(
      s.snapshot,
      '{conflict_resolutions}',
      coalesce(s.snapshot->'conflict_resolutions', '[]'::jsonb) || jsonb_build_array(
        jsonb_build_object(
          'conflict_assessment_id', p_assessment_id,
          'field', p_field,
          'value', p_value,
          'updated_by', app_user(),
          'updated_at', now()
        )
      ),
      true
    );
  end if;

  update crs set snapshot = v_updated where id = p_crs_id;
end $$;

revoke execute on function apply_conflict_to_crs(int, int, text, text, int) from public;
grant execute on function apply_conflict_to_crs(int, int, text, text, int) to ecp_app;

-- ---- Grants to ecp_app
grant update (doc_category, precedence_rank) on documents to ecp_app;
grant select, insert, delete on project_doc_categories to ecp_app;
grant update (doc_category, precedence_rank, updated_by, updated_at) on project_doc_categories to ecp_app;
grant select, insert on extracted_references to ecp_app;
grant select, insert on conflict_assessments to ecp_app;
grant update (
  doc_a_category, doc_a_precedence_rank, ref_a_page, ref_a_clause, ref_a_req_id, values_a, excerpt_a,
  doc_b_category, doc_b_precedence_rank, ref_b_page, ref_b_clause, ref_b_req_id, values_b, excerpt_b,
  precedence_status, winning_doc_id, superseded_doc_id,
  status, resolution_note, resolved_value,
  target_crs_id, target_comment_id, target_crs_field,
  decided_by, decided_at, updated_at
) on conflict_assessments to ecp_app;

-- ---- Row-level security (idempotent creation)
alter table project_doc_categories enable row level security;
alter table extracted_references enable row level security;
alter table conflict_assessments enable row level security;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_doc_categories' and policyname = 'read') then
    create policy read on project_doc_categories for select
      using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_doc_categories' and policyname = 'add') then
    create policy add on project_doc_categories for insert
      with check ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_doc_categories' and policyname = 'change') then
    create policy change on project_doc_categories for update
      using ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]))
      with check ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'project_doc_categories' and policyname = 'remove') then
    create policy remove on project_doc_categories for delete
      using ((select app_role()) in ('REVIEWER', 'PROJECT_MANAGER') and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'extracted_references' and policyname = 'mine') then
    create policy mine on extracted_references
      using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]))
      with check (
        (select app_role()) <> 'CUSTOMER'
        and project_id = any ((select my_projects())::int[])
        and exists (
          select 1 from reference_files f
          where f.id = file_id and f.project_id = extracted_references.project_id and f.revision_id = extracted_references.revision_id
        )
      );
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'extracted_references' and policyname = 'limited') then
    create policy limited on extracted_references as restrictive
      using (revision_id <> all ((select my_blocked_revisions())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'conflict_assessments' and policyname = 'mine') then
    create policy mine on conflict_assessments
      using ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]))
      with check ((select app_role()) <> 'CUSTOMER' and project_id = any ((select my_projects())::int[]));
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'conflict_assessments' and policyname = 'limited') then
    create policy limited on conflict_assessments as restrictive
      using (
        rev_a_id <> all ((select my_blocked_revisions())::int[])
        and rev_b_id <> all ((select my_blocked_revisions())::int[])
      );
  end if;
end $$;
