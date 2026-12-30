-- NOT APPLIED. Needs owner approval, then run it by hand on the Neon database.
--
-- phi_access_log was protected by having no update or delete policy. Neon connects
-- as the table owner, which skips row policies, so the rows could be changed.
-- This makes the table itself refuse.

create or replace function public.phi_access_log_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'phi_access_log is append-only';
end;
$$;

drop trigger if exists trg_phi_access_log_append_only on public.phi_access_log;
create trigger trg_phi_access_log_append_only
  before update or delete or truncate on public.phi_access_log
  for each statement execute function public.phi_access_log_append_only();
