import { createHmac, timingSafeEqual } from "node:crypto";

// Signed, read-only leads feed for The Bridge CRM, which pulls it on a schedule (the CRM is not on the public
// internet, so it cannot receive pushes). Same signing scheme as Mozart Clip's contacts feed:
//   request:  x-bridge-timestamp + x-bridge-signature = HMAC(secret, `${ts}.GET./api/bridge/leads`)
//   response: x-bridge-timestamp echoed + x-bridge-response-signature = HMAC(secret, `${ts}.${body}`)
// Off unless BRIDGE_LEADS_ENABLED=true and BRIDGE_CONNECTOR_SECRET (32+ chars) are set.

export const BRIDGE_LEADS_PATH = "/api/bridge/leads";
export const MAX_LEADS = 5000;
const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
  Vary: "x-bridge-timestamp, x-bridge-signature",
  "X-Content-Type-Options": "nosniff",
};
const hmac = (secret, value) => createHmac("sha256", secret).update(value).digest("hex");

export function verifyLeadsRequest(request, secret, now = new Date()) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== BRIDGE_LEADS_PATH || url.search) throw new Error("Invalid connector request");
  const timestamp = request.headers.get("x-bridge-timestamp") || "";
  const signature = request.headers.get("x-bridge-signature") || "";
  if (!/^\d{1,12}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) throw new Error("Unauthorized");
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > 300) throw new Error("Unauthorized");
  const expected = Buffer.from(hmac(secret, `${timestamp}.GET.${BRIDGE_LEADS_PATH}`), "hex");
  const actual = Buffer.from(signature, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Unauthorized");
  return timestamp;
}

// The most recent MAX_LEADS leads, oldest first. Internal notes are never included.
export async function collectLeads(db, now = new Date()) {
  const rows = await db.lead.findMany({
    orderBy: { createdAt: "desc" },
    take: MAX_LEADS,
    select: { id: true, createdAt: true, fullName: true, email: true, phone: true, interest: true, ageRange: true, page: true, status: true, consentText: true },
  });
  return {
    version: 1,
    product: "legacy-partners",
    observedAt: now.toISOString(),
    leads: rows.reverse().map((l) => ({
      ref: l.id,
      createdAt: l.createdAt.toISOString(),
      fullName: String(l.fullName).slice(0, 100),
      email: String(l.email).trim().toLowerCase(),
      phone: l.phone ? String(l.phone).slice(0, 40) : null,
      interest: String(l.interest).slice(0, 60),
      ageRange: l.ageRange ? String(l.ageRange).slice(0, 20) : null,
      page: l.page ? String(l.page).slice(0, 200) : null,
      status: String(l.status).slice(0, 20),
      consentText: String(l.consentText).slice(0, 1000),
    })),
  };
}

export async function handleBridgeLeads(request, { getDb, env = process.env, now = new Date() }) {
  const secret = env.BRIDGE_CONNECTOR_SECRET;
  if (env.BRIDGE_LEADS_ENABLED !== "true" || typeof secret !== "string" || secret.length < 32) {
    return Response.json({ error: "Connector unavailable" }, { status: 503, headers: privateHeaders });
  }
  let timestamp;
  try {
    timestamp = verifyLeadsRequest(request, secret, now);
  } catch {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers: privateHeaders });
  }
  try {
    // ASCII-only body so both sides sign exactly the same bytes.
    const raw = JSON.stringify(await collectLeads(await getDb(), now)).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    return new Response(raw, {
      headers: { ...privateHeaders, "Content-Type": "application/json; charset=utf-8", "x-bridge-timestamp": timestamp, "x-bridge-response-signature": hmac(secret, `${timestamp}.${raw}`) },
    });
  } catch {
    return Response.json({ error: "Leads unavailable" }, { status: 503, headers: privateHeaders });
  }
}
