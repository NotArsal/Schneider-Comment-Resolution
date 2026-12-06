-- As 010, for project codes and customer names. Fails, and changes nothing, if two such rows exist: rename one first.
create unique index one_project_code on projects (lower(code));
create unique index one_customer_name on customers (lower(name));
