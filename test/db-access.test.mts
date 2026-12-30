import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { FetchStub, makeReq, readJson } from "./harness.mts";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://sb.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

const route = await import("../src/app/api/db/[...path]/route.ts");
const { TABLES } = await import("../src/lib/db-policy.ts");

const stub = new FetchStub();
stub.install();

const MINE = "11111111-1111-4111-8111-111111111111";
const THEIRS = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";
type Role = "patient" | "admin" | "caregiver" | "viewer" | "stranger";
type Verb = "GET" | "POST" | "PATCH" | "DELETE";

/** One circle (MINE) that the caller belongs to with `role`. row-mine is in it; row-theirs is another patient's. */
function world(role: Role, logWorks = true) {
  const me = role === "patient" ? MINE : ME;
  stub.reset();
  stub.on("/auth/v1/user", () => ({ json: { id: me } }));
  stub.on("/rest/v1/phi_access_log", () => (logWorks ? { status: 201, text: "" } : { status: 500, text: "down" }));
  stub.on(`/rest/v1/care_circle?patient_id=eq.${MINE}&member_user_id=eq.${me}`, () => ({
    json: role === "stranger" || role === "patient" ? [] : [{ id: "cc1", care_role: role }],
  }));
  stub.on(`/rest/v1/care_circle?patient_id=eq.${THEIRS}&member_user_id`, () => ({ json: [] }));
  stub.on("id=eq.row-mine&select=patient_id", () => ({ json: [{ patient_id: MINE }] }));
  stub.on("id=eq.row-theirs&select=patient_id", () => ({ json: [{ patient_id: THEIRS }] }));
  stub.on("id=eq.row-gone&select=patient_id", () => ({ json: [] }));
  stub.on("/rest/v1/", () => ({ json: [{ id: "row-mine", patient_id: MINE }] }));
  return me;
}

async function call(verb: Verb, target: string, body?: unknown, headers: Record<string, string> = {}) {
  const table = target.split("?")[0];
  const res = await route[verb](
    makeReq(`https://app.test/api/db/${target}`, {
      method: verb,
      headers: { authorization: "Bearer t", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: { path: table.split("/") } },
  );
  return readJson(res);
}

/** Requests that changed a clinical table. */
const writes = () => stub.calls.filter((c) => c.method !== "GET" && c.url.includes("/rest/v1/") && !c.url.includes("phi_access_log") && !c.url.includes("rpc/"));
const logs = () => stub.calls.filter((c) => c.url.includes("phi_access_log")).map((c) => JSON.parse(c.body!)[0]);
const reads = (t: string) => stub.calls.filter((c) => c.method === "GET" && c.url.includes(`/rest/v1/${t}?`) && !c.url.includes("select=patient_id&limit=1"));

const YES: Record<string, Record<Verb, Role[]>> = {
  medications: { GET: ["viewer", "caregiver", "admin", "patient"], POST: ["caregiver", "admin", "patient"], PATCH: ["caregiver", "admin", "patient"], DELETE: ["admin", "patient"] },
  appointments: { GET: ["viewer", "caregiver", "admin", "patient"], POST: ["caregiver", "admin", "patient"], PATCH: ["caregiver", "admin", "patient"], DELETE: ["admin", "patient"] },
  care_tasks: { GET: ["viewer", "caregiver", "admin", "patient"], POST: ["caregiver", "admin", "patient"], PATCH: ["caregiver", "admin", "patient"], DELETE: ["admin", "patient"] },
  medication_logs: { GET: ["viewer", "caregiver", "admin", "patient"], POST: ["caregiver", "admin", "patient"], PATCH: [], DELETE: ["caregiver", "admin", "patient"] },
  vault_files: { GET: ["caregiver", "admin", "patient"], POST: [], PATCH: [], DELETE: [] },
  care_circle: { GET: ["viewer", "caregiver", "admin", "patient"], POST: [], PATCH: [], DELETE: [] },
  care_circle_alerts: { GET: ["viewer", "caregiver", "admin", "patient"], POST: [], PATCH: [], DELETE: [] },
  patient_vitals_shared: { GET: ["viewer", "caregiver", "admin", "patient"], POST: [], PATCH: [], DELETE: [] },
};

test("every role gets exactly what the original rules gave it, on every table", async () => {
  assert.deepEqual(Object.keys(TABLES).sort(), Object.keys(YES).sort());
  for (const [table, verbs] of Object.entries(YES)) {
    for (const verb of ["GET", "POST", "PATCH", "DELETE"] as Verb[]) {
      for (const role of ["viewer", "caregiver", "admin", "patient", "stranger"] as Role[]) {
        const me = world(role);
        const target = verb === "GET" ? `${table}?patient_id=eq.${MINE}` : verb === "POST" ? table : `${table}?id=eq.row-mine`;
        const body = verb === "POST" ? { patient_id: MINE, medication_id: "row-mine" } : verb === "PATCH" ? { notes: "x" } : undefined;
        const { status } = await call(verb, target, body);
        const label = `${role} ${verb} ${table}`;
        if (verbs[verb].includes(role)) {
          assert.equal(status, 200, label);
          const [row] = logs();
          assert.equal(row.patient_id, MINE, label);
          assert.equal(row.actor_user_id, me, label);
          assert.equal(row.actor_role, role, label);
          assert.equal(row.action, { GET: "view", POST: "create", PATCH: "update", DELETE: "delete" }[verb], label);
          assert.equal(row.resource_type, TABLES[table].resource, label);
          assert.equal(row.detail.outcome, "ok", label);
        } else {
          assert.equal(status, 403, label);
          assert.equal(writes().length, 0, label);
          assert.equal(logs().filter((r) => r.detail.outcome === "ok").length, 0, label);
        }
      }
    }
  }
});

test("a refused attempt by a member is on the log", async () => {
  world("viewer");
  await call("DELETE", "medications?id=eq.row-mine");
  assert.equal(logs()[0].detail.outcome, "refused");
  assert.equal(logs()[0].actor_user_id, ME);
});

test("tables the app does not use here cannot be reached", async () => {
  for (const t of ["patients", "phi_access_log", "user_mfa", "care_circle_invites", "constructor", "medications/x"]) {
    world("admin");
    assert.equal((await call("GET", `${t}?patient_id=eq.${MINE}`)).status, 403, t);
    assert.equal((await call("PATCH", `${t}?patient_id=eq.${MINE}`, { a: 1 })).status, 403, t);
    assert.equal(writes().length, 0, t);
  }
});

test("an admin in one circle cannot write into another patient's record", async () => {
  const tries: Array<[Verb, string, unknown?]> = [
    ["POST", `medications?patient_id=eq.${MINE}`, { patient_id: THEIRS, name: "x" }],
    ["POST", "medications", [{ patient_id: MINE, name: "x" }, { patient_id: THEIRS, name: "x" }]],
    ["POST", `medications?patient_id=eq.${MINE}`, { name: "x" }],
    ["POST", "medications", { id: "row-theirs", patient_id: MINE, name: "x" }],
    ["POST", "medication_logs", { patient_id: MINE, medication_id: "row-theirs" }],
    ["PATCH", `medications?id=eq.row-theirs&patient_id=eq.${MINE}`, { active: false }],
    ["PATCH", "medications?id=eq.row-mine", { patient_id: THEIRS }],
    ["PATCH", "medications?id=eq.row-gone", { active: false }],
    ["PATCH", `medications?patient_id=eq.${MINE}`, { active: false }],
    ["PATCH", "medications?id=in.(row-mine,row-theirs)", { active: false }],
    ["DELETE", `medications?id=eq.row-theirs&patient_id=eq.${MINE}`],
    ["DELETE", `medications?patient_id=eq.${MINE}`],
    ["DELETE", "medications?id=eq.row-mine&id=eq.row-theirs"],
  ];
  for (const [verb, target, body] of tries) {
    world("admin");
    const { status } = await call(verb, target, body);
    assert.ok(status === 400 || status === 403, `${verb} ${target} gave ${status}`);
    assert.equal(writes().length, 0, `${verb} ${target}`);
  }
});

test("a member cannot read another patient's rows", async () => {
  for (const q of [
    `patient_id=eq.${THEIRS}`, `patient_id=neq.${MINE}`, `patient_id=in.(${MINE},${THEIRS})`,
    `patient_id=eq.${MINE}&patient_id=eq.${THEIRS}`, "id=eq.row-theirs", `patient_id=neq.${MINE}&id=eq.row-mine`, "select=*", "",
  ]) {
    world("admin");
    assert.equal((await call("GET", `medications?${q}`)).status, 403, q);
    assert.equal(reads("medications").length, 0, q);
  }
  world("admin");
  assert.equal((await call("GET", `care_circle?member_user_id=eq.${THEIRS}`)).status, 403);
});

test("a change is limited to that row and that patient", async () => {
  world("admin");
  await call("PATCH", "care_tasks?id=eq.row-mine", { completed: true });
  const url = new URL(writes()[0].url);
  assert.equal(url.searchParams.get("id"), "eq.row-mine");
  assert.equal(url.searchParams.get("patient_id"), `eq.${MINE}`);
});

test("the server decides who the change is from, and never does an upsert", async () => {
  world("caregiver");
  await call("POST", "medications?on_conflict=id", { patient_id: MINE, name: "x", created_by: THEIRS }, { prefer: "return=representation,resolution=merge-duplicates" });
  const w = writes()[0];
  assert.equal(JSON.parse(w.body!)[0].created_by, ME);
  assert.equal(w.headers.Prefer ?? w.headers.prefer, "return=representation");
  assert.ok(!w.url.includes("on_conflict"));
  world("caregiver");
  await call("PATCH", "care_tasks?id=eq.row-mine", { completed: false, completed_by: null });
  assert.equal(JSON.parse(writes()[0].body!).completed_by, null);
});

test("a view that cannot be logged is not shown to the family", async () => {
  world("caregiver", false);
  const r = await call("GET", `medications?patient_id=eq.${MINE}`);
  assert.equal(r.status, 503);
  assert.ok(!JSON.stringify(r.body).includes("row-mine"));
  // Alerts and the patient's own screens still open.
  world("caregiver", false);
  assert.equal((await call("GET", `care_circle_alerts?patient_id=eq.${MINE}`)).status, 200);
  world("patient", false);
  assert.equal((await call("GET", `medications?patient_id=eq.${MINE}`)).status, 200);
  // A saved change is reported as saved.
  world("caregiver", false);
  assert.equal((await call("PATCH", "medications?id=eq.row-mine", { active: false })).status, 200);
});

test("your own membership rows still load", async () => {
  world("viewer");
  assert.equal((await call("GET", `care_circle?member_user_id=eq.${ME}&select=*`)).status, 200);
});

test("a calendar date from Neon stays a plain date", async () => {
  const { types } = await import("@neondatabase/serverless");
  assert.equal(types.getTypeParser(1082)("2026-12-31"), "2026-12-31");
});

/** Routes with no patient record in them. Anything else has to log. */
const NO_PATIENT_DATA: Record<string, string> = {
  "auth/change-password": "account only",
  "auth/login": "account only",
  "auth/mfa/activate": "account only",
  "auth/mfa/disable": "account only",
  "auth/mfa/enroll": "account only",
  "auth/mfa/login-verify": "account only",
  "auth/mfa/status": "account only",
  "auth/refresh": "account only",
  "auth/request-reset": "account only",
  "auth/reset": "account only",
};

test("every API route that touches a patient writes to the access log", async () => {
  const root = path.resolve(import.meta.dirname, "../src/app/api");
  const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith("route.ts"));
  assert.ok(files.length >= 20);
  for (const f of files) {
    const name = path.dirname(f);
    const logsIt = (await readFile(path.join(root, f), "utf8")).includes("logPhiAccess({");
    if (name in NO_PATIENT_DATA) assert.ok(!logsIt, `${name} logs now, so take it off the list`);
    else assert.ok(logsIt, `${name} does not log. Call logPhiAccess, or list it in NO_PATIENT_DATA with a reason.`);
  }
});
