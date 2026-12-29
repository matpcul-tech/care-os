import { NextRequest, NextResponse } from 'next/server';
import { bearerToken, getUserId, isPatientOrMember } from '@/lib/api-auth';
import { neonRest, sqlQuery } from '@/lib/neon-compat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_TABLES = new Set([
  'alerts',
  'appointments',
  'care_circle',
  'care_circle_alerts',
  'medications',
  'patient_vitals_shared',
  'patients',
  'tasks',
  'vault_files',
]);

async function handle(req: NextRequest, { params }: { params: { path: string[] } }) {
  const token = bearerToken(req);
  const userId = await getUserId(token);
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const table = (params.path || [])[0] || '';
  if (!ALLOWED_TABLES.has(table)) {
    return NextResponse.json({ error: 'Table not allowed' }, { status: 403 });
  }

  // Alert opt-in, phone, and STOP state are changed only through
  // /api/circle/alert-settings, which scopes the write to the caller.
  if (table === 'care_circle' && req.method !== 'GET' && req.method !== 'HEAD') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const qs = new URLSearchParams(req.nextUrl.searchParams);
  let bodyText: string | undefined;
  let parsedBody: any = null;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    bodyText = await req.text();
    if (bodyText) {
      try { parsedBody = JSON.parse(bodyText); } catch {}
    }
  }

  // Enforce patient ownership / care_circle membership (replaces Supabase RLS)
  let patientId = '';
  const pidFilter = qs.get('patient_id');
  if (pidFilter && pidFilter.startsWith('eq.')) {
    patientId = pidFilter.slice(3);
  } else if (table === 'patients' && qs.get('id')?.startsWith('eq.')) {
    patientId = qs.get('id')!.slice(3);
  } else if (parsedBody && !Array.isArray(parsedBody) && typeof parsedBody.patient_id === 'string') {
    patientId = parsedBody.patient_id;
  } else if (qs.get('id')?.startsWith('eq.')) {
    // Look up patient_id from the target row for PATCH/DELETE by id
    const rowId = qs.get('id')!.slice(3);
    const lookup = await sqlQuery<{ patient_id?: string }>(
      `SELECT patient_id FROM "public"."${table}" WHERE id = $1 LIMIT 1`,
      [rowId]
    ).catch(() => ({ rows: [] as Array<{ patient_id?: string }> }));
    if (lookup.rows[0]?.patient_id) {
      patientId = lookup.rows[0].patient_id;
    }
  } else if (table === 'care_circle' && qs.get('member_user_id') === `eq.${userId}`) {
    // User querying their own care_circle memberships
    return neonRest(`${table}?${qs.toString()}`, {
      method: req.method,
      headers: req.headers,
      body: bodyText,
    });
  }

  if (!patientId || !(await isPatientOrMember(userId, patientId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return neonRest(`${table}?${qs.toString()}`, {
    method: req.method,
    headers: req.headers,
    body: bodyText,
  });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
