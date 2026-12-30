import { neonRest, databaseReady } from '@/lib/neon-compat';
/**
 * HIPAA audit-trail helper (§164.312(b)).
 *
 * Writes a row into public.phi_access_log. Used by every route that opens or
 * changes a patient's records. The database triggers on the clinical tables also
 * write a row per change, but on Neon they cannot see who is signed in
 * (auth.uid() is empty), so the rows from here are the ones that name the person.
 *
 * The write is tried twice. If both fail, the row goes to the server log and this
 * returns false. Routes that show someone else's record then refuse to show it.
 */

const DATABASE_READY = databaseReady();

export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'download'
  | 'upload'
  | 'ai_query'
  | 'alert_sent'
  | 'view';

export type AuditResource =
  | 'vault_file'
  | 'ai_chat'
  | 'alert'
  | 'medication'
  | 'medication_log'
  | 'appointment'
  | 'care_task'
  | 'care_circle'
  | 'invite'
  | 'vitals';

export interface AuditEntry {
  patientId: string;
  action: AuditAction;
  resourceType: AuditResource;
  actorUserId?: string | null;
  actorRole?: string | null;
  resourceId?: string | null;
  detail?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
}

/** Pull best-effort client context (ip, user-agent) from a request's headers. */
export function requestContext(headers: Headers): { ip: string | null; userAgent: string | null } {
  const ip =
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    headers.get('x-real-ip') ||
    null;
  return { ip, userAgent: headers.get('user-agent') };
}

export async function logPhiAccess(entry: AuditEntry): Promise<boolean> {
  if (!DATABASE_READY) return false;
  const row = {
    patient_id: entry.patientId,
    actor_user_id: entry.actorUserId ?? null,
    actor_role: entry.actorRole ?? null,
    action: entry.action,
    resource_type: entry.resourceType,
    resource_id: entry.resourceId ?? null,
    detail: entry.detail ?? {},
    source: 'api',
    ip: entry.ip ?? null,
    user_agent: entry.userAgent ?? null,
  };
  let reason = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await neonRest(`phi_access_log`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify([row]),
      });
      if (r.ok) return true;
      reason = String(r.status);
    } catch (e) {
      reason = (e as Error).name;
    }
  }
  // Ids and the action only: no file name, address, or browser.
  const { detail: _detail, ip: _ip, user_agent: _ua, ...ids } = row;
  console.error('[audit] not stored', reason, JSON.stringify(ids));
  return false;
}
