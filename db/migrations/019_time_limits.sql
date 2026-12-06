-- Time limits for the app's own connections (system inspection of 4 December 2026, item 1).
-- Without them a query that hangs, or a transaction left open, holds one of the pool's connections for good: ten of those and every page waits.
-- Far above anything the app does (the slowest page at full size takes seconds); only a stuck connection meets them. The connection is then
-- closed and lib/db.ts throws it away. The owner, migrations and backups have no limit.
alter role ecp_app set statement_timeout = '2min';
alter role ecp_app set idle_in_transaction_session_timeout = '5min';
