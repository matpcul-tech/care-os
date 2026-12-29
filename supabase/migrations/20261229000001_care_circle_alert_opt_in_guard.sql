-- Permission guard for family alert opt-in on public.care_circle.
--
-- CareIQ migration 0024 adds sms_opt_in, email_opt_in, and sms_stopped_at.
-- That migration is not applied here. This file only tightens who may change
-- those fields, and it stays safe if the columns are not present yet.
--
-- A signed-in member may change alert settings on their own row only.
-- sms_stopped_at is set by a STOP reply and cleared by START, not by the app.
-- Viewers cannot opt in. Service-role API writes (auth.uid() is null) stay
-- allowed so /api/circle/alert-settings can enforce the same rules.
--
-- NOT APPLIED. Do not run this against production without owner approval.

create or replace function public.care_circle_guard_alert_opt_in()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  new_json jsonb := to_jsonb(new);
  old_json jsonb := to_jsonb(old);
  actor uuid := auth.uid();
begin
  if actor is null then
    return new;
  end if;

  if tg_op = 'UPDATE' and actor is distinct from old.member_user_id then
    if (new_json ? 'sms_opt_in' and new_json->'sms_opt_in' is distinct from old_json->'sms_opt_in')
       or (new_json ? 'email_opt_in' and new_json->'email_opt_in' is distinct from old_json->'email_opt_in')
       or (new_json ? 'sms_stopped_at' and new_json->'sms_stopped_at' is distinct from old_json->'sms_stopped_at')
       or (new.member_phone is distinct from old.member_phone)
    then
      raise exception 'you can change only your own alert settings';
    end if;
  end if;

  if new_json ? 'sms_stopped_at'
     and new_json->'sms_stopped_at' is distinct from old_json->'sms_stopped_at'
  then
    raise exception 'text alert STOP state can only be changed by START or STOP';
  end if;

  if coalesce(new.care_role, 'caregiver') = 'viewer' then
    if coalesce((new_json->>'sms_opt_in')::boolean, false)
       or coalesce((new_json->>'email_opt_in')::boolean, false)
    then
      raise exception 'viewers cannot opt in to alert texts or emails';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists care_circle_guard_alert_opt_in on public.care_circle;
create trigger care_circle_guard_alert_opt_in
  before update on public.care_circle
  for each row
  execute function public.care_circle_guard_alert_opt_in();
