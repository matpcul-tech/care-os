import { Pool, types } from '@neondatabase/serverless';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';

// A calendar date stays "2026-12-31", the form the screens expect. The driver's default turns it into a timestamp.
types.setTypeParser(types.builtins.DATE, (v: string) => v);

let _pool: Pool | null = null;

function supabaseUrl(): string {
  return (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/$/, '');
}

/** True when Neon is configured, or when the test harness still stubs Supabase HTTP. */
export function databaseReady(): boolean {
  return Boolean(process.env.DATABASE_URL) || Boolean(supabaseUrl());
}

function useSupabaseFetch(): boolean {
  return !process.env.DATABASE_URL && Boolean(supabaseUrl());
}

async function supabaseFetch(
  kind: 'rest' | 'auth' | 'storage',
  pathWithQuery: string,
  init?: RequestInit,
): Promise<Response> {
  const prefix = kind === 'rest' ? '/rest/v1/' : kind === 'auth' ? '/auth/v1/' : '/storage/v1/object/';
  const headers: Record<string, string> = {};
  const incoming = init?.headers;
  if (incoming) {
    new Headers(incoming).forEach((v, k) => {
      headers[k] = v;
    });
  }
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
  const auth = headers.authorization || headers.Authorization || '';
  const userJwt = Boolean(auth) && auth !== `Bearer ${service}`;
  if (!headers.apikey) headers.apikey = userJwt ? (anon || service) : (service || anon);
  if (!auth && service) headers.Authorization = `Bearer ${service}`;
  else if (auth && !headers.Authorization) headers.Authorization = auth;
  return fetch(`${supabaseUrl()}${prefix}${pathWithQuery.replace(/^\/+/, '')}`, {
    ...init,
    headers,
  });
}

export function getPool(): Pool {
  if (!_pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is required.');
    }
    _pool = new Pool({ connectionString });
  }
  return _pool;
}

export async function sqlQuery<T = Record<string, any>>(
  text: string,
  params: unknown[] = []
): Promise<{ rows: T[]; rowCount: number }> {
  const res = await getPool().query(text, params);
  return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
}

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET || process.env.VAULT_KEY_HEX || process.env.CAREIQ_ALERT_SIGNING_KEY;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('AUTH_SECRET environment variable (at least 16 chars) is required.');
    }
    return 'dev-only-insecure-careos-auth-secret-change-me';
  }
  return secret;
}

function b64uEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64uDecode(str: string): Buffer {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export interface TokenPayload {
  sub: string;
  email: string;
  kind: 'access' | 'refresh';
  iat: number;
  exp: number;
}

export function signJwt(sub: string, email: string, kind: 'access' | 'refresh', ttlSec: number): { token: string; exp: number } {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + ttlSec;
  const header = b64uEncode(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = b64uEncode(Buffer.from(JSON.stringify({ sub, email, kind, iat: now, exp })));
  const data = `${header}.${payload}`;
  const sig = b64uEncode(crypto.createHmac('sha256', getAuthSecret()).update(data).digest());
  return { token: `${data}.${sig}`, exp };
}

export function verifyJwt(token: string, expectedKind?: 'access' | 'refresh'): TokenPayload | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const [header, payload, sig] = parts;
    const expectedSig = b64uEncode(crypto.createHmac('sha256', getAuthSecret()).update(`${header}.${payload}`).digest());
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(b64uDecode(payload).toString('utf8')) as TokenPayload;
    if (!parsed.sub || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    if (expectedKind && parsed.kind !== expectedKind) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function mintSessionTokens(userId: string, email: string) {
  const access = signJwt(userId, email, 'access', 60 * 60 * 12); // 12h
  const refresh = signJwt(userId, email, 'refresh', 60 * 60 * 24 * 30); // 30d
  return {
    access_token: access.token,
    refresh_token: refresh.token,
    expires_at: access.exp,
    token_type: 'bearer',
    user: { id: userId, email },
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
function qIdent(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid identifier: ${name}`);
  return `"${name}"`;
}

function parseFilterValue(raw: string): { op: string; val: unknown } {
  const dot = raw.indexOf('.');
  if (dot < 0) return { op: '=', val: raw };
  const prefix = raw.slice(0, dot);
  const rest = raw.slice(dot + 1);
  switch (prefix) {
    case 'eq': return { op: '=', val: rest };
    case 'neq': return { op: '!=', val: rest };
    case 'gt': return { op: '>', val: rest };
    case 'gte': return { op: '>=', val: rest };
    case 'lt': return { op: '<', val: rest };
    case 'lte': return { op: '<=', val: rest };
    case 'ilike': return { op: 'ILIKE', val: rest.replace(/\*/g, '%') };
    case 'like': return { op: 'LIKE', val: rest.replace(/\*/g, '%') };
    case 'is': return { op: 'IS', val: rest === 'null' ? null : rest === 'true' };
    case 'in': {
      const inner = rest.startsWith('(') && rest.endsWith(')') ? rest.slice(1, -1) : rest;
      const vals = inner ? inner.split(',').map((s) => s.trim().replace(/^"|"$/g, '')) : [];
      return { op: 'IN', val: vals };
    }
    default: return { op: '=', val: raw };
  }
}

/**
 * Drop-in server-side replacement for Supabase PostgREST (/rest/v1/...) backed by Neon Postgres.
 */
export async function neonRest(pathWithQuery: string, init?: RequestInit): Promise<Response> {
  if (useSupabaseFetch()) {
    return supabaseFetch('rest', pathWithQuery, init);
  }
  try {
    const clean = pathWithQuery.replace(/^\/+/, '');
    const [rawPath, rawQs = ''] = clean.split('?');
    const method = (init?.method || 'GET').toUpperCase();
    const qs = new URLSearchParams(rawQs);
    const headersObj: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((v, k) => { headersObj[k.toLowerCase()] = v; });
    }
    const prefer = headersObj['prefer'] || '';
    const wantsRep = prefer.includes('return=representation');

    // RPC calls: rpc/<fn>
    if (rawPath.startsWith('rpc/')) {
      const fnName = rawPath.slice(4);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const entries = Object.entries(body as Record<string, unknown>);
      const params: unknown[] = [];
      const argsSql = entries.map(([k, v]) => {
        params.push(v);
        return `${qIdent(k)} => $${params.length}`;
      }).join(', ');
      const res = await sqlQuery(`SELECT "public".${qIdent(fnName)}(${argsSql}) AS result`, params);
      if (res.rows.length === 1 && 'result' in res.rows[0]) {
        return jsonResp(res.rows[0].result, 200);
      }
      return jsonResp(res.rows, 200);
    }

    const table = qIdent(rawPath);
    const params: unknown[] = [];
    const whereClauses: string[] = [];
    let selectCols = '*';
    let orderSql = '';
    let limitSql = '';
    let onConflict = '';

    qs.forEach((val, key) => {
      if (key === 'select') {
        if (val && val !== '*') {
          selectCols = val.split(',').map((c) => {
            const trimmed = c.trim();
            return trimmed === '*' ? '*' : qIdent(trimmed);
          }).join(', ');
        }
      } else if (key === 'order') {
        const parts = val.split(',').map((seg) => {
          const [col, dir] = seg.trim().split('.');
          return `${qIdent(col)} ${dir === 'desc' ? 'DESC' : 'ASC'}`;
        });
        orderSql = `ORDER BY ${parts.join(', ')}`;
      } else if (key === 'limit') {
        const n = Math.max(0, parseInt(val, 10) || 0);
        limitSql = `LIMIT ${n}`;
      } else if (key === 'on_conflict') {
        onConflict = val.split(',').map((c) => qIdent(c.trim())).join(', ');
      } else if (key === 'offset') {
        // ignored or applied below
      } else {
        const { op, val: parsedVal } = parseFilterValue(val);
        const col = qIdent(key);
        if (op === 'IS') {
          whereClauses.push(parsedVal === null ? `${col} IS NULL` : `${col} IS ${parsedVal ? 'TRUE' : 'FALSE'}`);
        } else if (op === 'IN') {
          const arr = parsedVal as unknown[];
          if (arr.length === 0) {
            whereClauses.push('FALSE');
          } else {
            const ph = arr.map((v) => { params.push(v); return `$${params.length}`; }).join(', ');
            whereClauses.push(`${col} IN (${ph})`);
          }
        } else {
          params.push(parsedVal);
          whereClauses.push(`${col} ${op} $${params.length}`);
        }
      }
    });

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

    if (method === 'GET') {
      const res = await sqlQuery(`SELECT ${selectCols} FROM "public".${table} ${whereSql} ${orderSql} ${limitSql}`, params);
      return jsonResp(res.rows, 200);
    }

    if (method === 'POST') {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const rows = Array.isArray(parsedBody) ? parsedBody : [parsedBody];
      const cols = Array.from(new Set(rows.flatMap((r: Record<string, unknown>) => Object.keys(r))));
      const qCols = cols.map((c) => qIdent(c)).join(', ');
      const tuples = rows.map((r: Record<string, unknown>) => {
        const ph = cols.map((c) => {
          const v = r[c];
          params.push(v === undefined ? null : v);
          return `$${params.length}`;
        });
        return `(${ph.join(', ')})`;
      });
      let conflictSql = '';
      if (prefer.includes('resolution=merge-duplicates')) {
        const conflictTarget = onConflict || (cols.includes('user_id') ? '"user_id"' : cols.includes('id') ? '"id"' : '');
        if (conflictTarget) {
          const upd = cols.map((c) => `${qIdent(c)} = EXCLUDED.${qIdent(c)}`).join(', ');
          conflictSql = `ON CONFLICT (${conflictTarget}) DO UPDATE SET ${upd}`;
        }
      } else if (prefer.includes('resolution=ignore-duplicates')) {
        conflictSql = onConflict ? `ON CONFLICT (${onConflict}) DO NOTHING` : 'ON CONFLICT DO NOTHING';
      }
      const retSql = wantsRep ? `RETURNING ${selectCols}` : '';
      const res = await sqlQuery(`INSERT INTO "public".${table} (${qCols}) VALUES ${tuples.join(', ')} ${conflictSql} ${retSql}`, params);
      return wantsRep ? jsonResp(res.rows, 201) : new Response(null, { status: 201 });
    }

    if (method === 'PATCH') {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
      const entries = Object.entries(parsedBody as Record<string, unknown>);
      const setParams: unknown[] = [];
      const setParts = entries.map(([k, v]) => {
        setParams.push(v);
        return `${qIdent(k)} = $${setParams.length}`;
      });
      // Re-index WHERE params after SET params
      const finalParams = [...setParams, ...params];
      const shiftedWhere = whereSql.replace(/\$(\d+)/g, (_m, n) => `$${Number(n) + setParams.length}`);
      const retSql = wantsRep ? `RETURNING ${selectCols}` : '';
      const res = await sqlQuery(`UPDATE "public".${table} SET ${setParts.join(', ')} ${shiftedWhere} ${retSql}`, finalParams);
      return wantsRep ? jsonResp(res.rows, 200) : new Response(null, { status: 204 });
    }

    if (method === 'DELETE') {
      const retSql = wantsRep ? `RETURNING ${selectCols}` : '';
      const res = await sqlQuery(`DELETE FROM "public".${table} ${whereSql} ${retSql}`, params);
      return wantsRep ? jsonResp(res.rows, 200) : new Response(null, { status: 204 });
    }

    return jsonResp({ message: `Unsupported method ${method}` }, 405);
  } catch (err: any) {
    console.error('[neonRest]', pathWithQuery.split('?')[0], err?.message);
    const status = err?.code === '23505' ? 409 : 500;
    return jsonResp({ message: err?.message || 'Database error', code: err?.code }, status);
  }
}

/**
 * Drop-in server-side replacement for Supabase Auth REST (/auth/v1/...) backed by auth.users + bcryptjs + HMAC JWTs.
 */
export async function neonAuth(pathWithQuery: string, init?: RequestInit): Promise<Response> {
  if (useSupabaseFetch()) {
    return supabaseFetch('auth', pathWithQuery, init);
  }
  try {
    const clean = pathWithQuery.replace(/^\/+/, '');
    const [rawPath, rawQs = ''] = clean.split('?');
    const method = (init?.method || 'GET').toUpperCase();
    const qs = new URLSearchParams(rawQs);
    const headers = new Headers(init?.headers);
    const authHeader = headers.get('authorization') || '';
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || '';

    // POST /token?grant_type=password | refresh_token
    if (rawPath === 'token' && method === 'POST') {
      const grantType = qs.get('grant_type');
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (grantType === 'password') {
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const { rows } = await sqlQuery<{ id: string; email: string; encrypted_password: string | null; deleted_at: string | null }>(
          'SELECT id, email, encrypted_password, deleted_at FROM auth.users WHERE lower(email) = $1 LIMIT 1',
          [email]
        );
        const user = rows[0];
        if (!user || user.deleted_at || !user.encrypted_password) {
          return jsonResp({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
        }
        const ok = await bcrypt.compare(password, user.encrypted_password);
        if (!ok) {
          return jsonResp({ error: 'invalid_grant', error_description: 'Invalid login credentials' }, 400);
        }
        await sqlQuery('UPDATE auth.users SET last_sign_in_at = now(), updated_at = now() WHERE id = $1', [user.id]);
        return jsonResp(mintSessionTokens(user.id, user.email), 200);
      }

      if (grantType === 'refresh_token') {
        const rt = String(body.refresh_token || '');
        const claims = verifyJwt(rt, 'refresh');
        if (!claims) {
          return jsonResp({ error: 'invalid_grant', error_description: 'Invalid refresh token' }, 401);
        }
        const { rows } = await sqlQuery<{ id: string; email: string; deleted_at: string | null }>(
          'SELECT id, email, deleted_at FROM auth.users WHERE id = $1 LIMIT 1',
          [claims.sub]
        );
        const user = rows[0];
        if (!user || user.deleted_at) {
          return jsonResp({ error: 'invalid_grant', error_description: 'User not found' }, 401);
        }
        return jsonResp(mintSessionTokens(user.id, user.email), 200);
      }
    }

    // GET /user or PUT /user
    if (rawPath === 'user') {
      const claims = verifyJwt(bearer, 'access');
      if (!claims) return jsonResp({ message: 'Invalid token' }, 401);
      const { rows } = await sqlQuery<{ id: string; email: string; raw_user_meta_data: Record<string, unknown> }>(
        'SELECT id, email, raw_user_meta_data FROM auth.users WHERE id = $1 AND deleted_at IS NULL LIMIT 1',
        [claims.sub]
      );
      const user = rows[0];
      if (!user) return jsonResp({ message: 'User not found' }, 401);
      if (method === 'GET') {
        return jsonResp({ id: user.id, email: user.email, user_metadata: user.raw_user_meta_data || {} }, 200);
      }
      if (method === 'PUT') {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (typeof body.password === 'string' && body.password.length >= 6) {
          const hash = await bcrypt.hash(body.password, 10);
          await sqlQuery('UPDATE auth.users SET encrypted_password = $1, updated_at = now() WHERE id = $2', [hash, user.id]);
        }
        return jsonResp({ id: user.id, email: user.email }, 200);
      }
    }

    // POST /recover
    if (rawPath === 'recover' && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const email = String(body.email || '').trim().toLowerCase();
      const redirectTo = qs.get('redirect_to') || '';
      const { rows } = await sqlQuery<{ id: string }>('SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1', [email]);
      if (rows[0]) {
        const recoveryJwt = signJwt(rows[0].id, email, 'access', 60 * 30).token;
        await sqlQuery('UPDATE auth.users SET recovery_token = $1, recovery_sent_at = now(), updated_at = now() WHERE id = $2', [
          recoveryJwt.slice(0, 64),
          rows[0].id,
        ]);
        if (process.env.RESEND_API_KEY && redirectTo) {
          const link = `${redirectTo}#access_token=${encodeURIComponent(recoveryJwt)}&type=recovery`;
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from: process.env.EMAIL_FROM || 'CareCircle <noreply@carecircleos.vercel.app>',
              to: [email],
              subject: 'Reset your CareCircle password',
              html: `<p>Click below to set a new password (valid for 30 minutes):</p><p><a href="${link}">Reset Password</a></p>`,
            }),
          }).catch(() => {});
        }
      }
      return jsonResp({}, 200);
    }

    // POST /logout
    if (rawPath === 'logout' && method === 'POST') {
      return new Response(null, { status: 204 });
    }

    // /admin/users or /admin/users/<id>
    if (rawPath === 'admin/users' && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const meta = body.user_metadata || {};
      const existing = await sqlQuery<{ id: string }>('SELECT id FROM auth.users WHERE lower(email) = $1 LIMIT 1', [email]);
      if (existing.rows[0]) {
        return jsonResp({ msg: 'A user with this email address has already been registered', error_code: 'email_exists' }, 422);
      }
      const userId = crypto.randomUUID();
      const hash = password ? await bcrypt.hash(password, 10) : null;
      await sqlQuery(
        `INSERT INTO auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
         VALUES ($1, 'authenticated', 'authenticated', $2, $3, now(), now(), '{"provider":"email","providers":["email"]}'::jsonb, $4::jsonb, now(), now())`,
        [userId, email, hash, JSON.stringify(meta)]
      );
      await sqlQuery(
        `INSERT INTO auth.identities (id, user_id, provider_id, provider, email, identity_data, created_at, updated_at)
         VALUES ($1, $2, $3, 'email', $4, $5::jsonb, now(), now())`,
        [crypto.randomUUID(), userId, userId, email, JSON.stringify({ sub: userId, email })]
      );
      return jsonResp({ id: userId, email, user_metadata: meta }, 200);
    }

    if (rawPath.startsWith('admin/users/')) {
      const targetId = decodeURIComponent(rawPath.slice('admin/users/'.length));
      if (method === 'GET') {
        const { rows } = await sqlQuery<{ id: string; email: string; raw_user_meta_data: Record<string, unknown> }>(
          'SELECT id, email, raw_user_meta_data FROM auth.users WHERE id = $1 LIMIT 1',
          [targetId]
        );
        if (!rows[0]) return jsonResp({ message: 'User not found' }, 404);
        return jsonResp({ id: rows[0].id, email: rows[0].email, user_metadata: rows[0].raw_user_meta_data || {} }, 200);
      }
      if (method === 'PUT') {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (typeof body.password === 'string' && body.password.length >= 6) {
          const hash = await bcrypt.hash(body.password, 10);
          await sqlQuery('UPDATE auth.users SET encrypted_password = $1, updated_at = now() WHERE id = $2', [hash, targetId]);
        }
        return jsonResp({ id: targetId }, 200);
      }
      if (method === 'DELETE') {
        await sqlQuery('DELETE FROM auth.users WHERE id = $1', [targetId]);
        return jsonResp({}, 200);
      }
    }

    return jsonResp({ message: `Unsupported auth route: ${method} ${rawPath}` }, 404);
  } catch (err: any) {
    console.error('[neonAuth]', pathWithQuery.split('?')[0], err?.message);
    return jsonResp({ message: err?.message || 'Auth error' }, 500);
  }
}

/**
 * Drop-in server-side replacement for Supabase Storage (/storage/v1/object/<bucket>/<path>) backed by public.app_storage_objects.
 */
export async function neonStorage(bucket: string, objectPath: string, init?: RequestInit): Promise<Response> {
  if (useSupabaseFetch()) {
    return supabaseFetch('storage', `${bucket}/${objectPath.replace(/^\/+/, '')}`, init);
  }
  try {
    const method = (init?.method || 'GET').toUpperCase();
    const cleanPath = objectPath.replace(/^\/+/, '');

    if (method === 'GET') {
      const { rows } = await sqlQuery<{ content: Buffer; content_type: string }>(
        'SELECT content, content_type FROM public.app_storage_objects WHERE bucket_id = $1 AND object_path = $2 LIMIT 1',
        [bucket, cleanPath]
      );
      if (!rows[0]) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(rows[0].content), {
        status: 200,
        headers: { 'Content-Type': rows[0].content_type || 'application/octet-stream' },
      });
    }

    if (method === 'POST' || method === 'PUT') {
      const headers = new Headers(init?.headers);
      const contentType = headers.get('content-type') || 'application/octet-stream';
      let buf: Buffer;
      if (init?.body instanceof Uint8Array) {
        buf = Buffer.from(init.body);
      } else if (init?.body instanceof ArrayBuffer) {
        buf = Buffer.from(new Uint8Array(init.body));
      } else if (typeof init?.body === 'string') {
        buf = Buffer.from(init.body);
      } else if (init?.body && typeof (init.body as Blob).arrayBuffer === 'function') {
        buf = Buffer.from(await (init.body as Blob).arrayBuffer());
      } else {
        buf = Buffer.alloc(0);
      }
      await sqlQuery(
        `INSERT INTO public.app_storage_objects (bucket_id, object_path, content_type, content, size_bytes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, now(), now())
         ON CONFLICT (bucket_id, object_path) DO UPDATE
         SET content_type = EXCLUDED.content_type, content = EXCLUDED.content, size_bytes = EXCLUDED.size_bytes, updated_at = now()`,
        [bucket, cleanPath, contentType, buf, buf.length]
      );
      return jsonResp({ Key: `${bucket}/${cleanPath}` }, 200);
    }

    if (method === 'DELETE') {
      await sqlQuery('DELETE FROM public.app_storage_objects WHERE bucket_id = $1 AND object_path = $2', [bucket, cleanPath]);
      return jsonResp({ message: 'Deleted' }, 200);
    }

    return new Response(null, { status: 405 });
  } catch (err: any) {
    console.error('[neonStorage]', bucket, objectPath, err?.message);
    return jsonResp({ message: err?.message || 'Storage error' }, 500);
  }
}
