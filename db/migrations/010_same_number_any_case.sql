-- Upper and lower case are the same in a document number and a revision (docs/edms-interface.md). The register and the import already
-- look them up that way. Fails, and changes nothing, if two such rows exist: rename one first.
create unique index one_document_number on documents (project_id, lower(number));
create unique index one_revision on revisions (document_id, lower(rev));
