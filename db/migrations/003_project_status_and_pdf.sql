-- Closing projects, and comments imported from PDF (19.1).
alter table projects add column status text not null default 'ACTIVE' check (status in ('ACTIVE', 'CLOSED'));
grant update (name, description, status) on projects to ecp_app;

alter table comments drop constraint comments_source_check;
alter table comments add constraint comments_source_check check (source in ('MANUAL', 'EXCEL', 'PDF', 'CUSTOMER', 'CARRIED_FORWARD'));
