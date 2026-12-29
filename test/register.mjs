// Registers the resolve hook in the main thread so route imports of
// `next/server` and the `@/` alias resolve during tests.
import { register } from "node:module";
import { pathToFileURL } from "node:url";

// Route modules read DATABASE_URL at load time to decide whether the
// database is configured. Tests stub fetch, so a dummy value is enough.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:5432/carecircle_test";
}
if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://sb.test";
}
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
}
if (!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
}

register("./loader.mjs", pathToFileURL(import.meta.dirname + "/"));
