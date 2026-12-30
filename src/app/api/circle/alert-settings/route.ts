import { neonRest, databaseReady } from '@/lib/neon-compat';
import { NextRequest, NextResponse } from 'next/server';
import { bearerToken, getCircleRole, getUserId } from '@/lib/api-auth';
import { logPhiAccess, requestContext } from '@/lib/audit';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  TEXT_ALERT_UNAVAILABLE,
  TEXT_ALERT_VIEWER,
  isMissingSchemaError,
  isViewerRole,
  parseAlertSettingsUpdate,
  type AlertSettingsInput,
} from '@/lib/alert-settings';

export const runtime = 'nodejs';

const RATE_LIMIT = { name: 'alert-settings', max: 30, windowSeconds: 60 };
const DATABASE_READY = databaseReady();

const SELECT =
  'id,patient_id,member_user_id,member_phone,care_role,sms_opt_in,email_opt_in,sms_stopped_at';

interface CircleAlertRow {
  id: string;
  patient_id: string;
  member_user_id: string;
  member_phone: string | null;
  care_role: string | null;
  sms_opt_in?: boolean | null;
  email_opt_in?: boolean | null;
  sms_stopped_at?: string | null;
}

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status, headers: { 'cache-control': 'private, no-store' } });
}

async function readError(res: Response): Promise<{ message?: string; code?: string }> {
  try {
    return (await res.json()) as { message?: string; code?: string };
  } catch {
    return {};
  }
}

async function loadOwnRows(userId: string): Promise<
  | { ok: true; rows: CircleAlertRow[] }
  | { ok: false; missing: boolean; status: number }
> {
  const r = await neonRest(
    `care_circle?member_user_id=eq.${encodeURIComponent(userId)}&select=${SELECT}&order=created_at.asc&limit=20`,
    { cache: 'no-store' },
  );
  if (!r.ok) {
    const err = await readError(r);
    if (isMissingSchemaError(err)) return { ok: false, missing: true, status: r.status };
    console.error('[alert-settings] lookup failed', r.status);
    return { ok: false, missing: false, status: r.status };
  }
  const rows = (await r.json()) as CircleAlertRow[];
  return { ok: true, rows: Array.isArray(rows) ? rows : [] };
}

function publicSettings(row: CircleAlertRow) {
  const viewer = isViewerRole(row.care_role);
  return {
    available: true,
    eligible: !viewer,
    sms_opt_in: Boolean(row.sms_opt_in),
    email_opt_in: Boolean(row.email_opt_in),
    member_phone: row.member_phone || null,
    sms_stopped: Boolean(row.sms_stopped_at),
    care_role: row.care_role || 'caregiver',
    ...(viewer ? { reason: TEXT_ALERT_VIEWER } : {}),
  };
}

export async function GET(req: NextRequest) {
  if (!DATABASE_READY) return bad('server misconfigured', 500);

  const userId = await getUserId(bearerToken(req));
  if (!userId) return bad('authentication required', 401);

  if (!(await checkRateLimit(RATE_LIMIT, userId))) {
    return bad('rate limit exceeded, please slow down', 429);
  }

  const loaded = await loadOwnRows(userId);
  if (!loaded.ok) {
    if (loaded.missing) {
      return NextResponse.json(
        { available: false, error: TEXT_ALERT_UNAVAILABLE },
        { headers: { 'cache-control': 'private, no-store' } },
      );
    }
    return bad('could not load alert settings', 502);
  }
  const row = loaded.rows[0];
  if (!row) return bad('no care_circle row found for this member', 404);
  return NextResponse.json(publicSettings(row), { headers: { 'cache-control': 'private, no-store' } });
}

export async function POST(req: NextRequest) {
  if (!DATABASE_READY) return bad('server misconfigured', 500);

  const userId = await getUserId(bearerToken(req));
  if (!userId) return bad('authentication required', 401);

  if (!(await checkRateLimit(RATE_LIMIT, userId))) {
    return bad('rate limit exceeded, please slow down', 429);
  }

  let body: AlertSettingsInput;
  try {
    body = (await req.json()) as AlertSettingsInput;
  } catch {
    return bad('invalid json body');
  }

  const loaded = await loadOwnRows(userId);
  if (!loaded.ok) {
    if (loaded.missing) return bad(TEXT_ALERT_UNAVAILABLE, 503);
    return bad('could not load alert settings', 502);
  }
  const row = loaded.rows[0];
  if (!row) return bad('no care_circle row found for this member', 404);

  const parsed = parseAlertSettingsUpdate(
    body,
    {
      member_phone: row.member_phone,
      sms_opt_in: Boolean(row.sms_opt_in),
      email_opt_in: Boolean(row.email_opt_in),
      sms_stopped_at: row.sms_stopped_at || null,
      care_role: row.care_role,
    },
    userId,
  );
  if (!parsed.ok) return bad(parsed.error, parsed.status);

  const patch = await neonRest(
    `care_circle?member_user_id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        sms_opt_in: parsed.value.sms_opt_in,
        email_opt_in: parsed.value.email_opt_in,
        member_phone: parsed.value.member_phone,
      }),
    },
  );

  if (!patch.ok) {
    const err = await readError(patch);
    if (isMissingSchemaError(err)) return bad(TEXT_ALERT_UNAVAILABLE, 503);
    console.error('[alert-settings] update failed', patch.status);
    return bad('update failed', 502);
  }

  const rows = (await patch.json()) as CircleAlertRow[];
  if (!Array.isArray(rows) || rows.length === 0) {
    return bad('no care_circle row found for this member', 404);
  }

  const ctx = requestContext(req.headers);
  await logPhiAccess({
    patientId: rows[0].patient_id ?? row.patient_id,
    actorUserId: userId,
    actorRole: await getCircleRole(userId, rows[0].patient_id ?? row.patient_id),
    action: 'update',
    resourceType: 'care_circle',
    resourceId: rows[0].id ?? row.id,
    detail: { change: 'alert_settings' },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  return NextResponse.json(
    { ok: true, ...publicSettings({ ...row, ...rows[0], ...parsed.value }) },
    { headers: { 'cache-control': 'private, no-store' } },
  );
}
