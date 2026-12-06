-- Indexes for the size in Table 14, found with scripts/load-test.ts. The access rules ask these on every read.
create index limited_documents on documents (id) where limited;
create index on project_members (user_id);
create index on comments (carried_from) where carried_from is not null;
create index on comments (duplicate_of) where duplicate_of is not null;
create index on comment_links (comment_b);
