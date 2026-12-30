-- NOT APPLIED. Needs owner approval, then run it by hand on the Neon database.
--
-- Creates CareCircle's access log on Neon and locks it. Use this file there, NOT
-- 20260508000002_phi_access_log.sql. That one needs the Supabase functions cc_role()
-- and auth.uid(). Without cc_role() it stops with an error and creates nothing. Without
-- auth.uid(), its triggers would make every save to the clinical tables fail. The app writes the log itself, with the person's name.
--
-- Safe to run twice. It does not touch CareIQ's audit_log or any existing row.

begin;

create table if not exists public.phi_access_log (
  id             uuid        primary key default gen_random_uuid(),
  patient_id     uuid        not null,
  actor_user_id  uuid,
  actor_role     text,
  action         text        not null,
  resource_type  text        not null,
  resource_id    uuid,
  detail         jsonb       not null default '{}'::jsonb,
  source         text        not null default 'api' check (source in ('api', 'trigger')),
  ip             text,
  user_agent     text,
  created_at     timestamptz not null default now()
);

create index if not exists phi_access_log_patient_idx on public.phi_access_log (patient_id, created_at desc);
create index if not exists phi_access_log_actor_idx on public.phi_access_log (actor_user_id, created_at desc);

-- No policies: only the app's own connection can read or add rows.
alter table public.phi_access_log enable row level security;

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

commit;
