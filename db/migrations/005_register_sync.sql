-- Batch synchronization of the document register (8.3).
alter table revisions add column synced_at timestamptz;
grant update (title, doc_type, discipline, edms_url) on documents to ecp_app;
grant update (effective_date, synced_at) on revisions to ecp_app;
