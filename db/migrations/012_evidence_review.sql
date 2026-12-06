-- A reviewer rejects one evidence item on its own, with a reason (14.1). It stays on record and no longer counts.
alter table evidence drop constraint evidence_approval_status_check, add constraint evidence_approval_status_check check (approval_status in ('PENDING', 'APPROVED', 'REJECTED')),
  add column reviewed_by int references users,
  add column reviewed_at timestamptz,
  add column review_remark text,
  add constraint rejected_with_reason check (approval_status <> 'REJECTED' or (reviewed_by is not null and reviewed_at is not null and review_remark is not null));
grant update (reviewed_by, reviewed_at, review_remark) on evidence to ecp_app;
