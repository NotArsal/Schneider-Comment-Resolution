-- Engineering Comment Platform, MVP schema. Section numbers refer to the V-1.1 proposal.
create extension if not exists vector;

create table customers (
  id   int generated always as identity primary key,
  name text not null unique
);

create table users (
  id            int generated always as identity primary key,
  email         text not null unique check (email = lower(email)),
  name          text not null,
  role          text not null check (role in ('ENGINEER','REVIEWER','PROJECT_MANAGER','CUSTOMER','AUDITOR','ADMIN','PLATFORM_ADMIN')),
  customer_id   int references customers,
  password_hash text not null,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  check ((role = 'CUSTOMER') = (customer_id is not null))
);

create table sessions (
  token_hash text primary key,
  user_id    int not null references users,
  expires_at timestamptz not null
);

create table projects (
  id          int generated always as identity primary key,
  customer_id int not null references customers,
  code        text not null unique,
  name        text not null,
  description text not null default '',
  created_by  int not null references users,
  created_at  timestamptz not null default now(),
  unique (id, customer_id)
);

-- Role x Customer x Project (4.3). Access to anything in a project needs a row here.
create table project_members (
  project_id  int not null references projects,
  user_id     int not null references users,
  can_approve boolean not null default false, -- Project Manager "Depends" in Table 3
  can_close   boolean not null default false, -- "where authorized" in Table 2
  primary key (project_id, user_id)
);

-- References only: the EDMS owns documents and revisions (8.1).
create table documents (
  id         int generated always as identity primary key,
  project_id int not null references projects,
  number     text not null,
  title      text not null,
  doc_type   text not null,
  discipline text not null,
  edms_url   text,
  created_by int not null references users,
  created_at timestamptz not null default now(),
  unique (project_id, number),
  unique (id, project_id)
);

create table revisions (
  id             int generated always as identity primary key,
  document_id    int not null references documents,
  rev            text not null,
  status         text not null default 'CURRENT' check (status in ('CURRENT','SUPERSEDED')),
  effective_date date,
  change_summary text not null default '',
  created_by     int not null references users,
  created_at     timestamptz not null default now(),
  unique (document_id, rev),
  unique (id, document_id)
);
create unique index one_current_revision on revisions (document_id) where status = 'CURRENT';

create table comments (
  id                int generated always as identity primary key,
  customer_id       int not null,
  project_id        int not null,
  document_id       int not null,
  revision_id       int not null,
  external_id       text,
  source            text not null check (source in ('MANUAL','EXCEL','CUSTOMER','CARRIED_FORWARD')),
  discipline        text not null,
  package_system    text,
  responsible_id    int references users,
  comment_type      text,
  raw_text          text not null,
  normalized_text   text not null,
  location          text,
  category          text,
  priority          text check (priority in ('LOW','MEDIUM','HIGH','URGENT')),
  severity          text check (severity in ('MINOR','MAJOR','CRITICAL')),
  due_date          date,
  status            text not null default 'NEW' check (status in (
    'NEW','IN_REVIEW','CLASSIFIED','RESPONSE_DRAFTED','CLARIFICATION_PENDING','DECISION_PENDING',
    'ACTION_PENDING','EVIDENCE_PENDING','APPROVAL_PENDING','CRS_PENDING','CLOSED',
    'REJECTED','DUPLICATE','WITHDRAWN','SUPERSEDED','REOPENED')),
  governing_ref     text,
  evidence_required boolean not null default true,
  duplicate_of      int references comments,
  carried_from      int references comments,
  embedding         vector(384) not null,
  created_by        int not null references users,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  -- One comment, one exact revision, all the way up the chain (7.4, 12.3).
  foreign key (project_id, customer_id)  references projects (id, customer_id),
  foreign key (document_id, project_id)  references documents (id, project_id),
  foreign key (revision_id, document_id) references revisions (id, document_id)
);
create index on comments (project_id, status);
create index on comments (revision_id);
create index on comments (responsible_id);
create index on comments using gin (to_tsvector('english', normalized_text));
-- ponytail: exact vector scan; an HNSW index filters after search and would drop authorized matches.
-- Add one with iterative scan when a project passes roughly 100k comments.

create table status_history (
  id          int generated always as identity primary key,
  comment_id  int not null references comments,
  from_status text,
  to_status   text not null,
  action      text not null,
  reason      text,
  user_id     int not null references users,
  at          timestamptz not null default clock_timestamp()
);
create index on status_history (comment_id);

create table ai_records (
  id             int generated always as identity primary key,
  comment_id     int not null references comments,
  kind           text not null check (kind in ('CLASSIFY','SIMILAR','SUMMARIZE','DRAFT')),
  output         jsonb not null,
  confidence     real,
  sources        jsonb not null default '[]',
  reason         text not null,
  model          text not null,
  prompt_version text not null,
  requested_by   int not null references users,
  at             timestamptz not null default now(),
  decision       text check (decision in ('ACCEPTED','MODIFIED','REJECTED')),
  reject_code    text check (reject_code in ('FACTUAL_ERROR','IRRELEVANT_SOURCE','MISSING_EVIDENCE','OTHER')),
  decision_reason text,
  final_output   jsonb,
  decided_by     int references users,
  decided_at     timestamptz
);
create index on ai_records (comment_id);

create table responses (
  id           int generated always as identity primary key,
  comment_id   int not null references comments,
  version      int not null,
  body         text not null,
  state        text not null default 'DRAFT' check (state in ('DRAFT','APPROVED','REJECTED','SUPERSEDED')),
  ai_record_id int references ai_records,
  created_by   int not null references users,
  created_at   timestamptz not null default now(),
  unique (comment_id, version)
);
create unique index one_approved_response on responses (comment_id) where state = 'APPROVED';

create table response_feedback (
  id          int generated always as identity primary key,
  response_id int not null references responses,
  verdict     text not null check (verdict in ('ACCEPTED','NOT_ACCEPTED')),
  remarks     text not null default '',
  user_id     int not null references users,
  at          timestamptz not null default now()
);

create table clarifications (
  id          int generated always as identity primary key,
  comment_id  int not null references comments,
  question    text not null,
  asked_by    int not null references users,
  asked_at    timestamptz not null default now(),
  answer      text,
  answered_by int references users,
  answered_at timestamptz,
  state       text not null default 'OPEN' check (state in ('OPEN','ANSWERED','RESOLVED'))
);
create index on clarifications (comment_id);

create table decisions (
  id          int generated always as identity primary key,
  comment_id  int not null references comments,
  body        text not null,
  rationale   text not null,
  state       text not null default 'PENDING' check (state in ('PENDING','APPROVED','REJECTED')),
  created_by  int not null references users,
  created_at  timestamptz not null default now(),
  approved_by int references users,
  approved_at timestamptz
);
create index on decisions (comment_id);

create table actions (
  id          int generated always as identity primary key,
  comment_id  int not null references comments,
  description text not null,
  assignee_id int not null references users,
  mandatory   boolean not null default true,
  due_date    date,
  state       text not null default 'OPEN' check (state in ('OPEN','DONE')),
  note        text,
  done_by     int references users,
  done_at     timestamptz,
  created_by  int not null references users,
  created_at  timestamptz not null default now()
);
create index on actions (comment_id);

create table evidence (
  id              int generated always as identity primary key,
  comment_id      int not null references comments,
  series          int not null, -- same series, next version = replacement (14.2)
  version         int not null,
  revision_id     int not null references revisions,
  evidence_type   text not null,
  file_name       text not null,
  storage_key     text not null unique,
  size            int not null,
  sha256          text not null,
  approval_status text not null default 'PENDING' check (approval_status in ('PENDING','APPROVED')),
  superseded      boolean not null default false,
  uploaded_by     int not null references users,
  uploaded_at     timestamptz not null default now(),
  unique (comment_id, series, version)
);

create table approvals (
  id          int generated always as identity primary key,
  comment_id  int not null references comments,
  kind        text not null check (kind in ('TECHNICAL','DECISION','CRS')),
  outcome     text not null check (outcome in ('APPROVED','REJECTED')),
  response_id int references responses,
  remarks     text not null default '',
  user_id     int not null references users,
  at          timestamptz not null default now()
);
create index on approvals (comment_id);

create table closures (
  id            int generated always as identity primary key,
  comment_id    int not null references comments,
  reason        text not null,
  governing_ref text not null,
  response_id   int not null references responses,
  user_id       int not null references users,
  at            timestamptz not null default now()
);

create table reopen_requests (
  id         int generated always as identity primary key,
  comment_id int not null references comments,
  reason     text not null,
  user_id    int not null references users,
  at         timestamptz not null default now()
);

create table crs (
  id           int generated always as identity primary key,
  project_id   int not null references projects,
  revision_id  int not null references revisions,
  version      int not null,
  status       text not null default 'DRAFT' check (status in ('DRAFT','REVIEW','APPROVED','PUBLISHED')),
  snapshot     jsonb not null,
  created_by   int not null references users,
  created_at   timestamptz not null default now(),
  approved_by  int references users,
  approved_at  timestamptz,
  published_by int references users,
  published_at timestamptz,
  unique (revision_id, version)
);

create table crs_items (
  crs_id      int not null references crs,
  comment_id  int not null references comments,
  response_id int not null references responses, -- ties the CRS to the exact approved response
  primary key (crs_id, comment_id)
);

create table knowledge (
  id            int generated always as identity primary key,
  comment_id    int not null references comments,
  project_id    int not null references projects,
  revision_id   int not null references revisions,
  discipline    text not null,
  problem       text not null,
  resolution    text not null,
  governing_ref text not null,
  state         text not null default 'DRAFT' check (state in ('DRAFT','REVIEWED','APPROVED','RETIRED')),
  embedding     vector(384) not null,
  created_at    timestamptz not null default now(),
  reviewed_by   int references users,
  reviewed_at   timestamptz
);
create index on knowledge (project_id, state);

create table audit_log (
  id         int generated always as identity primary key,
  at         timestamptz not null default clock_timestamp(),
  user_id    int references users,
  project_id int references projects,
  entity     text not null,
  entity_id  int,
  action     text not null,
  old_value  jsonb,
  new_value  jsonb,
  ip         text
);
create index on audit_log (project_id, id);
create index on audit_log (entity, entity_id);

-- Append-only and immutable records (14.2, 14.4, 14.5). Two layers: these triggers,
-- and the app role below, which is never granted the privilege in the first place.
create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name;
end $$;

create trigger audit_append_only   before update or delete on audit_log      for each row execute function forbid_change();
create trigger audit_no_truncate   before truncate         on audit_log      for each statement execute function forbid_change();
create trigger history_append_only before update or delete on status_history for each row execute function forbid_change();

create function forbid_published_crs_change() returns trigger language plpgsql as $$
begin
  if old.status = 'PUBLISHED' then
    raise exception 'Published CRS versions cannot be changed';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
create trigger crs_published_locked before update or delete on crs for each row execute function forbid_published_crs_change();

-- App role: no DELETE anywhere except sessions, and UPDATE only on columns that may change.
do $$ begin
  if not exists (select from pg_roles where rolname = 'ecp_app') then create role ecp_app login; end if;
end $$;
grant usage on schema public to ecp_app;
grant select, insert on all tables in schema public to ecp_app;
grant delete on sessions, project_members to ecp_app;
grant update (name, role, customer_id, active, password_hash) on users to ecp_app;
grant update (can_approve, can_close) on project_members to ecp_app;
grant update (status) on revisions to ecp_app;
grant update (responsible_id, comment_type, category, priority, severity, due_date, status, governing_ref,
              evidence_required, duplicate_of, updated_at) on comments to ecp_app;
grant update (state) on responses to ecp_app;
grant update (answer, answered_by, answered_at, state) on clarifications to ecp_app;
grant update (state, approved_by, approved_at) on decisions to ecp_app;
grant update (state, note, done_by, done_at) on actions to ecp_app;
grant update (approval_status, superseded) on evidence to ecp_app;
grant update (status, approved_by, approved_at, published_by, published_at) on crs to ecp_app;
grant update (state, reviewed_by, reviewed_at) on knowledge to ecp_app;
grant update (decision, reject_code, decision_reason, final_output, decided_by, decided_at) on ai_records to ecp_app;
