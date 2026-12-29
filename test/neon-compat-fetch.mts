// Test-only stand-in for src/lib/neon-compat.ts.
// Production talks to Neon over the serverless driver. The existing suite
// stubs global fetch and answers Supabase-shaped URLs, so this module
// forwards neonRest, neonAuth, and neonStorage to those same URLs.
// JWT helpers stay on the real module.

export {
  getPool,
  sqlQuery,
  signJwt,
  verifyJwt,
  mintSessionTokens,
} from "../src/lib/neon-compat.ts";
export type { TokenPayload } from "../src/lib/neon-compat.ts";

function baseUrl(): string {
  return (process.env.NEXT_PUBLIC_SUPABASE_URL || "https://sb.test").replace(/\/+$/, "");
}

function serviceKey(): string {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "service-role-key";
}

function anonKey(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "anon-key";
}

function headerMap(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init?.headers) return out;
  const h = new Headers(init.headers);
  h.forEach((v, k) => {
    out[k] = v;
  });
  if (out.authorization && !out.Authorization) out.Authorization = out.authorization;
  if (out["content-type"] && !out["Content-Type"]) out["Content-Type"] = out["content-type"];
  if (out.prefer && !out.Prefer) out.Prefer = out.prefer;
  return out;
}

function withServiceRole(init?: RequestInit): Record<string, string> {
  const headers = headerMap(init);
  const key = serviceKey();
  headers.apikey = key;
  headers.Authorization = `Bearer ${key}`;
  return headers;
}

function withCallerJwt(init: RequestInit | undefined, token: string): Record<string, string> {
  const headers = headerMap(init);
  headers.apikey = anonKey();
  headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function neonRest(pathWithQuery: string, init?: RequestInit): Promise<Response> {
  const clean = pathWithQuery.replace(/^\/+/, "");
  const incoming = headerMap(init);
  const auth = incoming.authorization || incoming.Authorization || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() || "";
  const headers = bearer ? withCallerJwt(init, bearer) : withServiceRole(init);
  return fetch(`${baseUrl()}/rest/v1/${clean}`, {
    method: init?.method || "GET",
    headers,
    body: init?.body,
    cache: "no-store",
  });
}

export async function neonAuth(pathWithQuery: string, init?: RequestInit): Promise<Response> {
  const clean = pathWithQuery.replace(/^\/+/, "");
  const incoming = headerMap(init);
  const headers: Record<string, string> = { ...incoming };
  if (!headers.apikey) headers.apikey = serviceKey();
  if (!headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${serviceKey()}`;
  }
  return fetch(`${baseUrl()}/auth/v1/${clean}`, {
    method: init?.method || "GET",
    headers,
    body: init?.body,
    cache: "no-store",
  });
}

export async function neonStorage(
  bucket: string,
  objectPath: string,
  init?: RequestInit,
): Promise<Response> {
  const cleanPath = objectPath.replace(/^\/+/, "");
  const headers = withServiceRole(init);
  return fetch(`${baseUrl()}/storage/v1/object/${bucket}/${cleanPath}`, {
    method: init?.method || "GET",
    headers,
    body: init?.body,
    cache: "no-store",
  });
}
