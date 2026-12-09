import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleBridgeLeads, BRIDGE_LEADS_PATH } from "../src/lib/bridge-leads.js";

const secret = "test_secret_".padEnd(40, "x");
const env = { BRIDGE_LEADS_ENABLED: "true", BRIDGE_CONNECTOR_SECRET: secret };
const now = new Date("2026-12-08T12:00:00Z");
const ts = String(Math.floor(now.getTime() / 1000));
const sign = (t, s = secret) => createHmac("sha256", s).update(`${t}.GET.${BRIDGE_LEADS_PATH}`).digest("hex");
const req = (headers = {}, path = BRIDGE_LEADS_PATH) => new Request(`https://legacypartners.agency${path}`, { headers });
const lead = { id: "l1", createdAt: new Date("2026-12-01T10:00:00Z"), fullName: "José Example", email: " Jose@Example.test ", phone: "(214) 555-0100", interest: "Term Life", ageRange: "31-45", page: "/", status: "new", consentText: "By submitting…" };
let dbCalls = 0;
const getDb = async () => { dbCalls++; return { lead: { findMany: async () => [lead] } }; };

test("disabled or weak secret answers 503 without touching the database", async () => {
  dbCalls = 0;
  for (const e of [{}, { BRIDGE_LEADS_ENABLED: "true", BRIDGE_CONNECTOR_SECRET: "short" }]) {
    const r = await handleBridgeLeads(req({ "x-bridge-timestamp": ts, "x-bridge-signature": sign(ts) }), { getDb, env: e, now });
    assert.equal(r.status, 503);
  }
  assert.equal(dbCalls, 0);
});

test("rejects unsigned, wrong-secret, stale, and query-string requests", async () => {
  dbCalls = 0;
  const old = String(Number(ts) - 600);
  for (const r of [
    req(),
    req({ "x-bridge-timestamp": ts, "x-bridge-signature": sign(ts, "other".padEnd(40, "y")) }),
    req({ "x-bridge-timestamp": old, "x-bridge-signature": sign(old) }),
    req({ "x-bridge-timestamp": ts, "x-bridge-signature": sign(ts) }, BRIDGE_LEADS_PATH + "?all=1"),
  ]) assert.equal((await handleBridgeLeads(r, { getDb, env, now })).status, 401);
  assert.equal(dbCalls, 0);
});

test("signed request gets a signed ASCII feed without internal notes", async () => {
  const r = await handleBridgeLeads(req({ "x-bridge-timestamp": ts, "x-bridge-signature": sign(ts) }), { getDb, env, now });
  assert.equal(r.status, 200);
  const raw = await r.text();
  assert.match(raw, /^[\x00-\x7f]*$/);
  assert.equal(r.headers.get("x-bridge-timestamp"), ts);
  assert.equal(r.headers.get("x-bridge-response-signature"), createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex"));
  assert.equal(r.headers.get("cache-control"), "private, no-store, max-age=0");
  const feed = JSON.parse(raw);
  assert.equal(feed.product, "legacy-partners");
  assert.equal(feed.leads[0].fullName, "José Example");
  assert.equal(feed.leads[0].email, "jose@example.test");
  assert.equal("notes" in feed.leads[0], false);
});
