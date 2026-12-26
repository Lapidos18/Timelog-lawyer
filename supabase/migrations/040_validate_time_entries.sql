begin;

-- Validate the same limits on direct database writes as in the journal.
alter table public.time_entries
  drop constraint if exists time_entries_duration_limit,
  drop constraint if exists time_entries_rate_nonnegative;
alter table public.time_entries
  add constraint time_entries_duration_limit check (duration_min between 1 and 1440),
  add constraint time_entries_rate_nonnegative check (hourly_rate >= 0 and hourly_rate <> 'NaN'::numeric);

commit;
