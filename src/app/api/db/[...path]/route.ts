import { NextRequest, NextResponse } from 'next/server';
import { bearerToken, getCircleRole, getUserId } from '@/lib/api-auth';
import { logPhiAccess, requestContext } from '@/lib/audit';
import { TABLES, bodyRows, eqFilter, mayUse, refusal, type Verb } from '@/lib/db-policy';
import { neonRest } from '@/lib/neon-compat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The browser's way to a patient's shared records.
 *
 * Every request is tied to one patient, taken from the rows it touches and not
 * from what the caller says alongside them. The caller's role for that patient
 * decides what they may do (src/lib/db-policy.ts), and each view, change, and
 * refusal is written to phi_access_log with who did it.
 */

const NO_STORE = { 'cache-control': 'private, no-store' };
const ACTION = { GET: 'view', POST: 'create', PATCH: 'update', DELETE: 'delete' } as const;

function deny(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

/** The patient a stored row belongs to. Null when there is no such row. */
async function patientOfRow(table: string, id: string): Promise<string | null> {
  const r = await neonRest(`${table}?id=eq.${encodeURIComponent(id)}&select=patient_id&limit=1`, { cache: 'no-store' });
  if (!r.ok) return null;
  const rows = (await r.json()) as Array<{ patient_id?: string }>;
  return Array.isArray(rows) && typeof rows[0]?.patient_id === 'string' ? rows[0].patient_id : null;
}

async function handle(req: NextRequest, { params }: { params: { path: string[] } }) {
  const token = bearerToken(req);
  const userId = await getUserId(token);
  if (!userId) return deny('Unauthorized', 401);

  const table = params.path?.length === 1 ? params.path[0] : '';
  const rule = Object.hasOwn(TABLES, table) ? TABLES[table] : null;
  if (!rule) return deny('Table not allowed', 403);

  const verb = req.method as Verb;
  if (rule.allow[verb] === undefined) return deny('Not allowed here', 403);
  const qs = new URL(req.url).searchParams;
  const prefer = req.headers.get('prefer')?.includes('return=representation') ? 'return=representation' : '';
  // Only what the database layer needs. A caller cannot ask for an upsert, which could overwrite another patient's row.
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(prefer ? { Prefer: prefer } : {}) };

  let patientId: string | null = null;
  let resourceId: string | null = null;
  let body: string | undefined;
  let query: URLSearchParams;

  if (verb === 'GET') {
    query = new URLSearchParams(qs);
    if (table === 'care_circle' && !qs.has('patient_id') && eqFilter(qs, 'member_user_id') === userId) {
      // The caller's own membership rows: their name, role, and alert settings.
      return neonRest(`${table}?${query}`, { headers, cache: 'no-store' });
    }
    patientId = eqFilter(qs, 'patient_id');
    if (!patientId && !qs.has('patient_id')) {
      resourceId = eqFilter(qs, 'id');
      if (resourceId) patientId = await patientOfRow(table, resourceId);
    }
    if (patientId) query.set('patient_id', `eq.${patientId}`);
  } else if (verb === 'POST') {
    // The patient is the one in the rows themselves. All rows must be for the same one.
    const rows = bodyRows(await req.text());
    if (!rows) return deny('invalid body', 400);
    const ids = new Set(rows.map((r) => r.patient_id));
    const only = ids.size === 1 ? rows[0].patient_id : null;
    if (typeof only !== 'string' || !only) return deny('one patient_id is required', 400);
    if (rows.some((r) => 'id' in r)) return deny('id is set by the server', 400);
    patientId = only;
    for (const r of rows) for (const c of rule.stamps ?? []) if (c in r) r[c] = r[c] === null ? null : userId;
    if (table === 'medication_logs') {
      for (const r of rows) {
        if (typeof r.medication_id !== 'string' || (await patientOfRow('medications', r.medication_id)) !== patientId) {
          return deny('that medication is not on this patient\'s list', 403);
        }
      }
    }
    body = JSON.stringify(rows);
    query = new URLSearchParams();
    if (qs.get('select')) query.set('select', qs.get('select')!);
  } else {
    // A change names one stored row, and that row says whose it is.
    resourceId = eqFilter(qs, 'id');
    if (!resourceId) return deny('one row id is required', 400);
    patientId = await patientOfRow(table, resourceId);
    query = new URLSearchParams({ id: `eq.${resourceId}`, patient_id: `eq.${patientId}` });
    if (verb === 'PATCH') {
      const rows = bodyRows(await req.text());
      if (!rows || rows.length !== 1) return deny('invalid body', 400);
      if ('patient_id' in rows[0] || 'id' in rows[0] || 'medication_id' in rows[0]) return deny('a record cannot be moved to another patient', 403);
      for (const c of rule.stamps ?? []) if (c in rows[0]) rows[0][c] = rows[0][c] === null ? null : userId;
      body = JSON.stringify(rows[0]);
    }
  }

  const role = patientId ? await getCircleRole(userId, patientId) : null;
  if (!patientId || !role) return deny('Forbidden', 403);

  const log = (outcome: 'ok' | 'refused' | 'failed', count: number | null) => {
    const ctx = requestContext(req.headers);
    return logPhiAccess({
      patientId: patientId!,
      actorUserId: userId,
      actorRole: role,
      action: ACTION[verb],
      resourceType: rule.resource,
      resourceId,
      detail: { outcome, ...(count === null ? {} : { count }) },
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
  };

  if (!mayUse(rule, verb, role)) {
    await log('refused', null);
    return deny(refusal(rule, verb), 403);
  }

  const res = await neonRest(`${table}?${query}`, { method: verb, headers, body, cache: 'no-store' });
  const text = await res.text();
  let count: number | null = null;
  if (res.ok && text) {
    try {
      const rows = JSON.parse(text) as unknown;
      if (Array.isArray(rows)) count = rows.length;
    } catch { /* not a list */ }
  }
  const logged = await log(res.ok ? 'ok' : 'failed', count);
  if (!res.ok) {
    console.error('[db]', table, verb, res.status, text.slice(0, 200));
    return deny('The request could not be completed.', res.status);
  }
  // Someone else's record is shown only when the view is on record. The patient's own
  // screens and alerts still open: logPhiAccess has then left the row in the server log.
  if (verb === 'GET' && !logged && role !== 'patient' && table !== 'care_circle_alerts') {
    return deny('This view could not be recorded in the access log, so it was not opened. Try again.', 503);
  }
  return new NextResponse(res.status === 204 || !text ? null : text, {
    status: res.status,
    headers: { ...NO_STORE, 'content-type': 'application/json' },
  });
}

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
