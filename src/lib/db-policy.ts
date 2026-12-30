import type { CareRole } from '@/lib/api-auth';

/**
 * What each circle role may do through /api/db.
 *
 * These are the rules from 20260508000001_care_role_scoped_access.sql. Postgres
 * enforced them while the browser spoke to Supabase. The Neon connection owns the
 * tables, so row policies do not apply to it and /api/db has to enforce them.
 *
 *   viewer     read, but not the vault list
 *   caregiver  read, add, and edit. No delete, except to untick a dose
 *   admin      everything here. The patient counts as admin
 */

export type Verb = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Rank = 0 | 1 | 2;

const RANK: Record<CareRole, Rank> = { viewer: 0, caregiver: 1, admin: 2 };
const VIEWER = 0;
const CAREGIVER = 1;
const ADMIN = 2;

interface TableRule {
  /** The name in the access log. */
  resource: 'medication' | 'medication_log' | 'appointment' | 'care_task' | 'vault_file' | 'care_circle' | 'alert' | 'vitals';
  /** The lowest role allowed. A verb that is not listed is refused for everyone. */
  allow: Partial<Record<Verb, Rank>>;
  /** Columns that name the person acting. The server fills them in; the browser cannot. */
  stamps?: string[];
}

export const TABLES: Record<string, TableRule> = {
  medications: { resource: 'medication', allow: { GET: VIEWER, POST: CAREGIVER, PATCH: CAREGIVER, DELETE: ADMIN }, stamps: ['created_by'] },
  medication_logs: { resource: 'medication_log', allow: { GET: VIEWER, POST: CAREGIVER, DELETE: CAREGIVER }, stamps: ['taken_by'] },
  appointments: { resource: 'appointment', allow: { GET: VIEWER, POST: CAREGIVER, PATCH: CAREGIVER, DELETE: ADMIN }, stamps: ['created_by'] },
  care_tasks: { resource: 'care_task', allow: { GET: VIEWER, POST: CAREGIVER, PATCH: CAREGIVER, DELETE: ADMIN }, stamps: ['created_by', 'completed_by'] },
  // The rest are read only here. Uploads, members, alert settings, and alerts have their own routes.
  vault_files: { resource: 'vault_file', allow: { GET: CAREGIVER } },
  care_circle: { resource: 'care_circle', allow: { GET: VIEWER } },
  care_circle_alerts: { resource: 'alert', allow: { GET: VIEWER } },
  patient_vitals_shared: { resource: 'vitals', allow: { GET: VIEWER } },
};

export function mayUse(rule: TableRule, verb: Verb, role: 'patient' | CareRole): boolean {
  const needs = rule.allow[verb];
  return needs !== undefined && RANK[role === 'patient' ? 'admin' : role] >= needs;
}

export function refusal(rule: TableRule, verb: Verb): string {
  if (rule.allow[verb] === ADMIN) return 'Only the patient or a circle admin can delete this.';
  if (verb === 'GET') return 'Your role in this circle cannot open this.';
  return 'Your role in this circle can view but not change this.';
}

/** The id in an `eq.<id>` filter. Null unless the filter is there exactly once and is a plain match. */
export function eqFilter(qs: URLSearchParams, key: string): string | null {
  const all = qs.getAll(key);
  if (all.length !== 1 || !all[0].startsWith('eq.')) return null;
  return all[0].slice(3) || null;
}

/** The rows in a request body, or null when it is not an object or a list of objects. */
export function bodyRows(text: string): Record<string, unknown>[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const ok = rows.length > 0 && rows.length <= 100 && rows.every((r) => r !== null && typeof r === 'object' && !Array.isArray(r));
    return ok ? (rows as Record<string, unknown>[]) : null;
  } catch {
    return null;
  }
}
