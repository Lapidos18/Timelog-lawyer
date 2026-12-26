begin;

-- A journal edit should not require a manually entered reason.
-- Keep existing reason values, the audit log and the issued-document guards.
drop trigger if exists require_time_change_reason on public.time_entries;

commit;
