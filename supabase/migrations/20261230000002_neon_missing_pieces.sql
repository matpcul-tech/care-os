-- NOT APPLIED. Needs owner approval, then run it by hand on the Neon database.
--
-- Adds what the Dec 30 check found missing on the shared CareIQ/CareCircle database:
--   1. request limits, which also cap password guesses
--   2. two-step sign-in (MFA)
--   3. each family member's alert text and email choices, all off to start
--
-- The same objects as 20260508000003, 20260508000004, and CareIQ's 0024, without the
-- grants to Supabase-only roles. Safe to run twice. No existing row's data is changed,
-- and nobody is sent anything: every opt-in starts off.

begin;

-- 1. Request limits
create table if not exists public.rate_limits (
  key          text        primary key,
  window_start timestamptz not null default now(),
  count        integer     not null default 0
);
alter table public.rate_limits enable row level security;

create or replace function public.rate_limit_hit(
  p_key text,
  p_max integer,
  p_window_seconds integer
) returns boolean
language plpgsql
set search_path = public
as $$
declare
  v_now   timestamptz := now();
  v_count integer;
begin
  insert into public.rate_limits as rl (key, window_start, count)
    values (p_key, v_now, 1)
  on conflict (key) do update
    set
      count = case
        when rl.window_start < v_now - make_interval(secs => p_window_seconds) then 1
        else rl.count + 1
      end,
      window_start = case
        when rl.window_start < v_now - make_interval(secs => p_window_seconds) then v_now
        else rl.window_start
      end
  returning rl.count into v_count;

  return v_count <= p_max;
end;
$$;

-- 2. Two-step sign-in
create table if not exists public.user_mfa (
  user_id          uuid        primary key references auth.users(id) on delete cascade,
  secret_cipher    text        not null,
  secret_iv        text        not null,
  enabled          boolean     not null default false,
  backup_codes     jsonb       not null default '[]'::jsonb,
  enrolled_at      timestamptz,
  updated_at       timestamptz not null default now()
);
alter table public.user_mfa enable row level security;

-- 3. Family alert choices, and the record of what was sent (member ids and outcomes only)
alter table public.care_circle add column if not exists sms_opt_in boolean not null default false;
alter table public.care_circle add column if not exists email_opt_in boolean not null default false;
alter table public.care_circle add column if not exists sms_stopped_at timestamptz;

create table if not exists public.care_circle_alert_sends (
  id          uuid        primary key default gen_random_uuid(),
  member_id   uuid        not null,
  patient_id  uuid        not null,
  channel     text        not null check (channel in ('sms', 'email')),
  status      text        not null,
  created_at  timestamptz not null default now()
);
create index if not exists care_circle_alert_sends_member_idx
  on public.care_circle_alert_sends (member_id, channel, created_at desc);
alter table public.care_circle_alert_sends enable row level security;

commit;
