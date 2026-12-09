// Uptime monitor for www + admin. Runs every minute (Cron Trigger).
// Sends one Telegram message when a check goes down and one when it recovers.
// Which checks are currently down is kept in KV (key "down").

// Codex environment per site: the alert's "Fix in Codex" link opens it.
const CODEX = {
  www: "https://chatgpt.com/local/6b1919c9-ee00-83ec-a14a-cac4eb1a20bb",
  admin: "https://chatgpt.com/local/6b19195f-6be8-83ec-aeb2-27066c9b1094",
};

const CHECKS = [
  { id: "www-home", fix: CODEX.www, url: "https://www.imheretravels.com/" },
  { id: "www-tours", fix: CODEX.www, url: "https://www.imheretravels.com/tours" },
  // /reviews renders per request and reads Firestore every time, so it is the
  // canary for Firebase/GCP problems (e.g. billing suspension).
  { id: "www-reviews", fix: CODEX.www, url: "https://www.imheretravels.com/reviews" },
  { id: "admin-home", fix: CODEX.admin, url: "https://admin.imheretravels.com/" },
  { id: "admin-api", fix: CODEX.admin, url: "https://admin.imheretravels.com/api/public/geo" },
];

const TIMEOUT_MS = 20_000;
// A check must fail this many runs in a row (1 run = 1 minute) before alerting.
const FAILS_BEFORE_ALERT = 2;

async function probe(check) {
  const started = Date.now();
  try {
    const res = await fetch(check.url, {
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "user-agent": "iht-uptime-monitor" },
      cf: { cacheTtl: 0 },
    });
    const ms = Date.now() - started;
    if (res.ok) return { ok: true, ms };
    const body = (await res.text())
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return { ok: false, ms, reason: `HTTP ${res.status}`, snippet: body.slice(0, 200) };
  } catch (err) {
    const timedOut = err?.name === "TimeoutError";
    return {
      ok: false,
      ms: Date.now() - started,
      reason: timedOut ? `timeout after ${TIMEOUT_MS / 1000}s` : String(err?.message || err),
    };
  }
}


// ─── GCP / Firebase checks ──────────────────────────────────────────────────
// Each returns { ok, reason?, snippet? } and goes through the same down/recover
// state machine as the URL checks above.

const GCP_PROJECT = "imheretravels-a3f81"; // prod (admin/.firebaserc)

// Products we depend on. Matched case-insensitively against affected_products.
const WATCHED_PRODUCTS = [
  "firestore", "cloud functions", "cloud run", "cloud scheduler",
  "cloud storage", "authentication", "identity platform", "cloud tasks",
  "hosting", "cloud build", "secret manager", "pub/sub",
];

async function statusFeed(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return { ok: true, note: `feed HTTP ${res.status}` }; // feed down ≠ us down
  const incidents = await res.json();
  const active = incidents.filter(
    (i) =>
      !i.end &&
      (i.affected_products || []).some((p) =>
        WATCHED_PRODUCTS.some((w) => p.title.toLowerCase().includes(w)),
      ),
  );
  if (!active.length) return { ok: true };
  return {
    ok: false,
    reason: active
      .map((i) => `${(i.affected_products || []).map((p) => p.title).join(", ")}: ${i.external_desc}`)
      .join(" | ")
      .slice(0, 400),
    snippet: active[0].uri ? `https://status.cloud.google.com/${active[0].uri}` : undefined,
  };
}

// Service-account access token (JWT bearer flow, RS256 via WebCrypto).
async function googleToken(env) {
  const sa = JSON.parse(env.GCP_SA_KEY);
  const now = Math.floor(Date.now() / 1000);
  const b64u = (b) =>
    btoa(typeof b === "string" ? b : String.fromCharCode(...new Uint8Array(b)))
      .replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64u(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/cloud-billing.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  }));
  const pem = sa.private_key.replace(/-----[^-]+-----|\s/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${header}.${claims}.${b64u(sig)}`,
  });
  if (!res.ok) throw new Error(`token HTTP ${res.status}: ${(await res.text()).slice(0, 150)}`);
  return (await res.json()).access_token;
}

// Is billing still enabled on the prod project? (Needs roles/browser only.)
async function billingCheck(env) {
  if (!env.GCP_SA_KEY) return { ok: true, note: "GCP_SA_KEY not set, skipped" };
  try {
    const token = await googleToken(env);
    const res = await fetch(
      `https://cloudbilling.googleapis.com/v1/projects/${GCP_PROJECT}/billingInfo`,
      { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, reason: `billing API HTTP ${res.status}: ${body?.error?.message || ""}`.slice(0, 200) };
    return body.billingEnabled
      ? { ok: true }
      : { ok: false, reason: "BILLING DISABLED on prod project: Firestore, Functions and Storage will fail. Fix the payment method." };
  } catch (err) {
    return { ok: false, reason: `billing check error: ${err.message}`.slice(0, 200) };
  }
}

const SERVICE_CHECKS = [
  { id: "gcp-billing", url: "https://console.cloud.google.com/billing", run: billingCheck },
  { id: "gcp-status", url: "https://status.cloud.google.com/", run: () => statusFeed("https://status.cloud.google.com/incidents.json") },
  { id: "firebase-status", url: "https://status.firebase.google.com/", run: () => statusFeed("https://status.firebase.google.com/incidents.json") },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function telegram(env, text) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) console.error(`Telegram ${res.status}: ${await res.text()}`);
}

const LINKS =
  '\n\n<a href="https://chatgpt.com/codex">Codex</a> · ' +
  '<a href="https://vercel.com/prodigitality">Vercel</a> · ' +
  '<a href="https://console.cloud.google.com/billing">GCP billing</a>' +
  '\n<i>GCP: sign in as bella@imheretravels.com or amer@imheretravels.com (project owners)</i>';

async function run(env) {
  // state: { [id]: { fails: number, since: ISO, alerted: boolean } }
  const prev = (await env.STATE.get("down", "json")) || {};
  const next = {};
  const results = await Promise.all([
    ...CHECKS.map(async (c) => ({ c, r: await probe(c) })),
    ...SERVICE_CHECKS.map(async (c) => {
      const t = Date.now();
      try {
        return { c, r: { ...(await c.run(env)), ms: Date.now() - t } };
      } catch (err) {
        // A check that crashes (e.g. status feed unreachable) is not an outage.
        return { c, r: { ok: true, ms: Date.now() - t, note: `check error: ${err.message}` } };
      }
    }),
  ]);
  const messages = [];

  for (const { c, r } of results) {
    console.log(`${r.ok ? "OK  " : "FAIL"} ${c.id} ${r.ms}ms ${r.reason || r.note || ""}`);
    const p = prev[c.id];
    if (!r.ok) {
      const s = {
        fails: (p?.fails || 0) + 1,
        since: p?.since || new Date().toISOString(),
        alerted: p?.alerted || false,
      };
      if (!s.alerted && s.fails >= FAILS_BEFORE_ALERT) {
        s.alerted = true;
        messages.push(
          `🔴 <b>${esc(c.id)} is DOWN</b>\n${esc(c.url)}\n${esc(r.reason)}` +
            (r.snippet ? `\n<i>${esc(r.snippet)}</i>` : "") +
            (c.fix ? `\n👉 <a href="${c.fix}">Fix in Codex (${c.id.split("-")[0]})</a>` : ""),
        );
      }
      next[c.id] = s;
    } else if (p?.alerted) {
      const mins = Math.round((Date.now() - Date.parse(p.since)) / 60000);
      messages.push(`🟢 <b>${esc(c.id)} recovered</b> after ~${mins} min\n${esc(c.url)}`);
    }
  }

  if (messages.length) await telegram(env, messages.join("\n\n") + LINKS);
  // Only write when something changed, to stay well inside KV's free write quota.
  if (JSON.stringify(prev) !== JSON.stringify(next)) await env.STATE.put("down", JSON.stringify(next));
  return results.map(({ c, r }) => ({ id: c.id, ...r }));
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(run(env));
  },
  // GET /test?key=… sends a test message; GET /?key=… runs the checks now.
  // Both need the TEST_KEY secret so nobody else can trigger alerts.
  async fetch(req, env) {
    const url = new URL(req.url);
    const { pathname } = url;
    if (!env.TEST_KEY || url.searchParams.get("key") !== env.TEST_KEY) {
      return new Response("not found\n", { status: 404 });
    }
    if (pathname === "/test") {
      await telegram(env, "✅ iht-monitor test message: alerts are wired up." +
          `\n👉 <a href="${CODEX.www}">Fix in Codex (www)</a>` +
          `\n👉 <a href="${CODEX.admin}">Fix in Codex (admin)</a>` +
          LINKS);
      return new Response("sent\n");
    }
    if (pathname === "/") return Response.json(await run(env));
    return new Response("not found\n", { status: 404 });
  },
};
