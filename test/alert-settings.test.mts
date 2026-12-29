import test from "node:test";
import assert from "node:assert/strict";
import { FetchStub, makeReq, readJson } from "./harness.mts";
import { normalizePhone } from "../src/lib/phone.ts";
import {
  TEXT_ALERT_STOPPED,
  TEXT_ALERT_UNAVAILABLE,
  parseAlertSettingsUpdate,
} from "../src/lib/alert-settings.ts";

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://sb.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";

const { GET, POST } = await import("../src/app/api/circle/alert-settings/route.ts");
const db = await import("../src/app/api/db/[...path]/route.ts");

const stub = new FetchStub();
stub.install();

const AUTH = { authorization: "Bearer good", "content-type": "application/json" };

const OWN = {
  id: "cc-self",
  member_user_id: "u1",
  member_phone: null as string | null,
  care_role: "caregiver",
  sms_opt_in: false,
  email_opt_in: false,
  sms_stopped_at: null as string | null,
};

function authed(row: Partial<typeof OWN> | null = OWN, userId = "u1") {
  stub.reset();
  stub.on("/auth/v1/user", () => ({ json: { id: userId } }));
  stub.on("/rest/v1/rpc/rate_limit_hit", () => ({ json: true }));
  stub.on("/rest/v1/care_circle?member_user_id", (c) => {
    if (c.method === "PATCH") {
      const patched = JSON.parse(c.body || "{}");
      return { json: [{ ...(row || OWN), ...patched, member_user_id: userId }] };
    }
    return { json: row ? [{ ...OWN, ...row, member_user_id: userId }] : [] };
  });
}

function post(body: unknown) {
  return POST(
    makeReq("https://care/api/circle/alert-settings", {
      method: "POST",
      headers: AUTH,
      body: JSON.stringify(body),
    }),
  );
}

test("normalizePhone accepts US and E.164 numbers", () => {
  assert.equal(normalizePhone("3125550101"), "+13125550101");
  assert.equal(normalizePhone("(312) 555-0101"), "+13125550101");
  assert.equal(normalizePhone("13125550101"), "+13125550101");
  assert.equal(normalizePhone("+13125550101"), "+13125550101");
  assert.equal(normalizePhone("123"), null);
  assert.equal(normalizePhone(""), null);
});

test("GET requires a signed-in member", async () => {
  authed();
  const res = await GET(makeReq("https://care/api/circle/alert-settings"));
  const { status } = await readJson(res);
  assert.equal(status, 401);
});

test("GET returns the caller's own settings, off by default", async () => {
  authed();
  const res = await GET(makeReq("https://care/api/circle/alert-settings", { headers: AUTH }));
  const { status, body } = await readJson(res);
  assert.equal(status, 200);
  assert.equal(body.available, true);
  assert.equal(body.eligible, true);
  assert.equal(body.sms_opt_in, false);
  assert.equal(body.email_opt_in, false);
  const lookup = stub.calls.find((c) => c.method === "GET" && c.url.includes("member_user_id=eq.u1"));
  assert.ok(lookup, "lookup must be scoped to the caller");
});

test("opting in stores a normalized phone and sms_opt_in on the caller's row", async () => {
  authed();
  const res = await post({
    sms_opt_in: true,
    member_phone: "(312) 555-0101",
    sms_consent: true,
  });
  const { status, body } = await readJson(res);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.sms_opt_in, true);
  assert.equal(body.member_phone, "+13125550101");
  const patch = stub.calls.find((c) => c.method === "PATCH")!;
  assert.match(patch.url, /member_user_id=eq\.u1/);
  const written = JSON.parse(patch.body || "{}");
  assert.equal(written.sms_opt_in, true);
  assert.equal(written.member_phone, "+13125550101");
  assert.equal("sms_stopped_at" in written, false);
  assert.equal(
    stub.calls.some((c) => /twilio\.com|api\.resend\.com|\/Messages\.json/i.test(c.url)),
    false,
  );
});

test("opting out turns sms_opt_in off", async () => {
  authed({ sms_opt_in: true, member_phone: "+13125550101" });
  const res = await post({ sms_opt_in: false });
  const { status, body } = await readJson(res);
  assert.equal(status, 200);
  assert.equal(body.sms_opt_in, false);
  const patch = stub.calls.find((c) => c.method === "PATCH")!;
  assert.equal(JSON.parse(patch.body || "{}").sms_opt_in, false);
});

test("email_opt_in can be turned on and off", async () => {
  authed();
  const on = await post({ email_opt_in: true });
  assert.equal((await readJson(on)).body.email_opt_in, true);
  authed({ email_opt_in: true });
  const off = await post({ email_opt_in: false });
  assert.equal((await readJson(off)).body.email_opt_in, false);
});

test("turning text alerts on without a valid phone is rejected", async () => {
  authed();
  const missing = await post({ sms_opt_in: true, sms_consent: true });
  assert.equal((await readJson(missing)).status, 400);
  authed();
  const bad = await post({ sms_opt_in: true, member_phone: "123", sms_consent: true });
  const { status, body } = await readJson(bad);
  assert.equal(status, 400);
  assert.match(body.error, /phone/i);
  assert.equal(stub.calls.some((c) => c.method === "PATCH"), false);
});

test("turning text alerts on without consent is rejected", async () => {
  authed();
  const res = await post({ sms_opt_in: true, member_phone: "3125550101" });
  const { status, body } = await readJson(res);
  assert.equal(status, 400);
  assert.match(body.error, /agree/i);
});

test("a member cannot change another member's settings", async () => {
  authed();
  const res = await post({
    member_user_id: "u-other",
    sms_opt_in: true,
    member_phone: "3125550101",
    sms_consent: true,
  });
  const { status, body } = await readJson(res);
  assert.equal(status, 403);
  assert.match(body.error, /only your own/i);
  assert.equal(stub.calls.some((c) => c.method === "PATCH"), false);
});

test("viewers cannot opt in and GET does not offer the switch", async () => {
  authed({ care_role: "viewer" });
  const get = await GET(makeReq("https://care/api/circle/alert-settings", { headers: AUTH }));
  const got = await readJson(get);
  assert.equal(got.status, 200);
  assert.equal(got.body.eligible, false);
  const res = await post({
    sms_opt_in: true,
    member_phone: "3125550101",
    sms_consent: true,
  });
  const { status } = await readJson(res);
  assert.equal(status, 403);
  assert.equal(stub.calls.some((c) => c.method === "PATCH"), false);
});

test("STOP state is explained and is not cleared by the switch", async () => {
  authed({ sms_stopped_at: "2026-12-01T00:00:00.000Z", member_phone: "+13125550101" });
  const get = await GET(makeReq("https://care/api/circle/alert-settings", { headers: AUTH }));
  const got = await readJson(get);
  assert.equal(got.body.sms_stopped, true);
  const res = await post({
    sms_opt_in: true,
    member_phone: "+13125550101",
    sms_consent: true,
  });
  const { status, body } = await readJson(res);
  assert.equal(status, 409);
  assert.equal(body.error, TEXT_ALERT_STOPPED);
  assert.equal(stub.calls.some((c) => c.method === "PATCH"), false);
});

test("missing opt-in columns leave GET available=false and keep POST from writing", async () => {
  stub.reset();
  stub.on("/auth/v1/user", () => ({ json: { id: "u1" } }));
  stub.on("/rest/v1/rpc/rate_limit_hit", () => ({ json: true }));
  stub.on("/rest/v1/care_circle?member_user_id", () => ({
    status: 400,
    json: { code: "42703", message: "column care_circle.sms_opt_in does not exist" },
  }));
  const get = await GET(makeReq("https://care/api/circle/alert-settings", { headers: AUTH }));
  const got = await readJson(get);
  assert.equal(got.status, 200);
  assert.equal(got.body.available, false);
  assert.equal(got.body.error, TEXT_ALERT_UNAVAILABLE);
  const res = await post({ sms_opt_in: false });
  const posted = await readJson(res);
  assert.equal(posted.status, 503);
  assert.equal(posted.body.error, TEXT_ALERT_UNAVAILABLE);
});

test("generic db PATCH cannot change care_circle alert settings", async () => {
  stub.reset();
  stub.on("/auth/v1/user", () => ({ json: { id: "u1" } }));
  const req = makeReq("https://care/api/db/care_circle?member_user_id=eq.u1", {
    method: "PATCH",
    headers: AUTH,
    body: JSON.stringify({ sms_opt_in: true }),
  }) as unknown as import("next/server").NextRequest & { nextUrl: URL };
  req.nextUrl = new URL("https://care/api/db/care_circle?member_user_id=eq.u1");
  const res = await db.PATCH(req, { params: { path: ["care_circle"] } });
  const { status } = await readJson(res);
  assert.equal(status, 403);
  assert.equal(stub.calls.some((c) => c.method === "PATCH"), false);
});

test("parseAlertSettingsUpdate rejects another member id", () => {
  const result = parseAlertSettingsUpdate(
    { member_user_id: "u-other", sms_opt_in: false },
    { member_phone: null, sms_opt_in: false, email_opt_in: false, sms_stopped_at: null, care_role: "caregiver" },
    "u1",
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 403);
});
