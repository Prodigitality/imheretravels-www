// Uptime monitor for www + admin. Runs every minute (Cron Trigger).
// Sends one Telegram message when a check goes down and one when it recovers.
// Which checks are currently down is kept in KV (key "down").
// Also relays sale alerts from admin (see "Sale alerts" below) and watches
// Stripe with a read-only key (see "Stripe" below).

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
  return res.ok;
}

const LINKS =
  '\n\n<a href="https://chatgpt.com/codex">Codex</a> · ' +
  '<a href="https://vercel.com/prodigitality">Vercel</a> · ' +
  '<a href="https://console.cloud.google.com/billing">GCP billing</a>' +
  '\n<i>GCP: sign in as bella@imheretravels.com or amer@imheretravels.com (project owners)</i>';

// ─── Sale alerts ────────────────────────────────────────────────────────────
// Admin's GET /api/monitor/sale-feed lists sale events from the last 2 hours as
// ready-made Telegram messages with stable keys (holds, reservations, unpaid
// holds, sell-outs, open/close, problems). Each key is sent once; sent keys are
// kept in KV "saleSeen" for SEEN_TTL_MS. While a sale is open the feed also
// names URLs to probe (sale page, booking form), which go through the same
// down/recover alerts as CHECKS.

const SALE_FEED_URL = "https://admin.imheretravels.com/api/monitor/sale-feed";
const SEEN_TTL_MS = 4 * 60 * 60_000; // > the feed's 2 h lookback
const MAX_SEPARATE = 10; // more new items than this in one run are sent as one message

async function saleFeed(env) {
  if (!env.SALE_MONITOR_KEY) return { check: { ok: true, note: "SALE_MONITOR_KEY not set, skipped" }, probes: [] };
  let feed;
  try {
    const res = await fetch(SALE_FEED_URL, {
      headers: { "x-monitor-key": env.SALE_MONITOR_KEY, "user-agent": "iht-uptime-monitor" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cf: { cacheTtl: 0 },
    });
    if (!res.ok) {
      return { check: { ok: false, reason: `sale feed HTTP ${res.status}`, snippet: (await res.text()).slice(0, 200) }, probes: [] };
    }
    feed = await res.json();
  } catch (err) {
    return { check: { ok: false, reason: `sale feed: ${err?.name === "TimeoutError" ? "timeout" : err.message}` }, probes: [] };
  }

  const now = Date.now();
  const stored = await env.STATE.get("saleSeen", "json");
  const seen = {};
  for (const [k, t] of Object.entries(stored || {})) if (now - t < SEEN_TTL_MS) seen[k] = t;
  const fresh = (feed.items || []).filter((i) => !(i.key in seen));

  if (!stored) {
    // First run: don't replay the last 2 hours, just say alerts are on.
    for (const i of feed.items || []) seen[i.key] = now;
    await telegram(env, "🔔 <b>Sale alerts are on</b>\nYou'll get a message for every slot hold, every reservation, holds that end unpaid, tours that sell out, the sale opening and closing, and any problem with a payment or booking.");
    await env.STATE.put("saleSeen", JSON.stringify(seen));
  } else if (fresh.length) {
    const separate = fresh.slice(0, MAX_SEPARATE);
    const rest = fresh.slice(MAX_SEPARATE);
    for (const i of separate) {
      const text = i.stripeIntentId && env.STRIPE_READ_KEY ? `${i.text}\n${await stripeDetails(env, i.stripeIntentId)}` : i.text;
      if (await telegram(env, text)) seen[i.key] = now;
    }
    if (rest.length && (await telegram(env, rest.map((i) => i.text).join("\n\n—\n\n").slice(0, 4000)))) {
      for (const i of rest) seen[i.key] = now;
    }
    await env.STATE.put("saleSeen", JSON.stringify(seen));
  }

  const probes = (feed.probes || []).map((p) => ({
    id: p.id,
    url: p.url,
    fix: p.id.startsWith("www") ? CODEX.www : CODEX.admin,
  }));
  return { check: { ok: true, note: `${(feed.items || []).length} items, ${fresh.length} new` }, probes };
}

// ─── Stripe (read-only key) ─────────────────────────────────────────────────
// Secret STRIPE_READ_KEY: a restricted live key that can only read
// PaymentIntents, Charges and Refunds. Two uses:
//  1. Problem items from the sale feed that carry stripeIntentId get the
//     payment's Stripe details appended (amount, status, card, decline reason,
//     refund, dispute) before they're sent.
//  2. The watcher: every run, list successful payments from the last few hours
//     straight from Stripe and ask admin (POST /api/monitor/stripe-check, same
//     SALE_MONITOR_KEY) whether it has a record of each. A payment admin doesn't
//     know (Payment Link, Dashboard charge, failed webhook) or a paid
//     reservation without a booking is sent once. Seen ids are kept in KV
//     "stripeSeen". This works even when admin's own webhook or key is broken.

const STRIPE_CHECK_URL = "https://admin.imheretravels.com/api/monitor/stripe-check";
const STRIPE_WINDOW_S = 3 * 60 * 60; // payments created in the last 3 h (< SEEN_TTL_MS)
const STRIPE_SETTLE_MS = 3 * 60_000; // give admin's payment webhook time to land first
const STRIPE_UNCHECKED_ALERT_MS = 15 * 60_000; // admin not answering: tell after this long
const STRIPE_MAX_PAGES = 3; // 100 payments per page

async function stripeGet(env, path) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { authorization: `Bearer ${env.STRIPE_READ_KEY}`, "stripe-version": "2024-06-20" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Stripe HTTP ${res.status}`);
  return body;
}

const money = (minor, currency = "gbp") =>
  `${String(currency).toLowerCase() === "gbp" ? "£" : `${String(currency).toUpperCase()} `}${(Number(minor || 0) / 100).toFixed(2)}`;

const PI_STATUS = {
  succeeded: "paid",
  processing: "processing",
  requires_payment_method: "not paid (card failed or never entered)",
  requires_action: "waiting on 3-D Secure",
  requires_confirmation: "not submitted",
  requires_capture: "authorised, not captured",
  canceled: "cancelled",
};

function clock(ms) {
  const f = (tz) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  const day = new Date(ms).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" });
  return `${day} ${f("Europe/London")} UK (${f("Asia/Manila")} PHT)`;
}

function cardText(charge) {
  const pm = charge?.payment_method_details;
  if (!pm) return null;
  if (pm.card) return `${pm.card.brand ? pm.card.brand[0].toUpperCase() + pm.card.brand.slice(1) : "Card"} ••${pm.card.last4}`;
  return pm.type || null;
}

/** Lines describing one payment, for appending to an alert. Never throws. */
async function stripeDetails(env, intentId) {
  try {
    const pi = await stripeGet(env, `payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`);
    const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    const lines = [
      `💳 <b>Stripe:</b> ${money(pi.amount, pi.currency)} · ${esc(PI_STATUS[pi.status] || pi.status)}` +
        (cardText(ch) ? ` · ${esc(cardText(ch))}` : ""),
    ];
    const err = pi.last_payment_error;
    if (err && pi.status !== "succeeded") {
      const code = [err.code, err.decline_code].filter(Boolean).join(" / ");
      lines.push(`✖ ${esc(code || err.type || "error")}${err.message ? `: ${esc(err.message)}` : ""}`);
    }
    if (ch?.outcome?.risk_level && !["normal", "not_assessed", "unknown"].includes(ch.outcome.risk_level)) {
      lines.push(`🛡 Radar risk: ${esc(ch.outcome.risk_level)}`);
    }
    if (ch?.amount_refunded > 0) {
      let status = "";
      try {
        const refunds = await stripeGet(env, `refunds?payment_intent=${encodeURIComponent(intentId)}&limit=10`);
        const st = [...new Set((refunds.data || []).map((r) => r.status))];
        if (st.length) status = ` (refund ${st.join(", ")})`;
      } catch {}
      lines.push(`↩️ Refunded ${money(ch.amount_refunded, pi.currency)} of ${money(pi.amount_received || pi.amount, pi.currency)}${esc(status)}`);
    }
    if (ch?.disputed) lines.push("⚠️ <b>Disputed</b>");
    return lines.join("\n");
  } catch (err) {
    return `💳 Stripe lookup failed: ${esc(err.message)}`;
  }
}

function stripePaymentText(pi, title, result) {
  const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  const who = [ch?.billing_details?.name, ch?.billing_details?.email || pi.receipt_email || pi.metadata?.email]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  return [
    `🚨 <b>${esc(title)}</b>`,
    `${money(pi.amount_received || pi.amount, pi.currency)}${cardText(ch) ? ` · ${esc(cardText(ch))}` : ""} · ${esc(clock(pi.created * 1000))}`,
    who || "(no name or email on the payment)",
    pi.description ? esc(pi.description) : "No description",
    result?.problem ? esc(result.problem) : "",
    result?.recordId ? `Admin payment record: ${esc(result.recordId)}` : "",
    `<a href="https://dashboard.stripe.com/payments/${esc(pi.id)}">Open in Stripe</a>`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function stripeWatch(env) {
  if (!env.STRIPE_READ_KEY) return { ok: true, note: "STRIPE_READ_KEY not set, skipped" };
  const now = Date.now();
  const payments = [];
  try {
    let after = null;
    for (let page = 0; page < STRIPE_MAX_PAGES; page++) {
      const q =
        `payment_intents?limit=100&created[gte]=${Math.floor(now / 1000) - STRIPE_WINDOW_S}` +
        `&expand[]=data.latest_charge${after ? `&starting_after=${after}` : ""}`;
      const list = await stripeGet(env, q);
      payments.push(...(list.data || []));
      if (!list.has_more || !list.data?.length) break;
      after = list.data[list.data.length - 1].id;
    }
  } catch (err) {
    return { ok: false, reason: `Stripe: ${err.message}` };
  }

  const stored = (await env.STATE.get("stripeSeen", "json")) || {};
  const seen = {};
  for (const [k, t] of Object.entries(stored)) if (now - t < SEEN_TTL_MS) seen[k] = t;
  let changed = Object.keys(seen).length !== Object.keys(stored).length;

  const due = [];
  for (const pi of payments) {
    if (pi.status !== "succeeded" || now - pi.created * 1000 < STRIPE_SETTLE_MS || `pi:${pi.id}` in seen) continue;
    const ch = pi.latest_charge && typeof pi.latest_charge === "object" ? pi.latest_charge : null;
    if (ch && ch.amount_refunded > 0 && ch.amount_refunded >= (pi.amount_received || pi.amount)) {
      seen[`pi:${pi.id}`] = now; // fully refunded: nothing to follow up
      changed = true;
      continue;
    }
    due.push(pi);
  }

  let outcome = { ok: true, note: `${payments.length} payments in ${STRIPE_WINDOW_S / 3600} h, ${due.length} to check` };
  if (due.length) {
    let results = null;
    try {
      const res = await fetch(STRIPE_CHECK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-monitor-key": env.SALE_MONITOR_KEY || "", "user-agent": "iht-uptime-monitor" },
        body: JSON.stringify({ payments: due.slice(0, 50).map((pi) => ({ id: pi.id, docId: pi.metadata?.stripe_payment_doc_id || null })) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cf: { cacheTtl: 0 },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      results = (await res.json()).results || {};
    } catch (err) {
      outcome = { ok: false, reason: `stripe-check: ${err?.name === "TimeoutError" ? "timeout" : err.message}` };
    }

    for (const pi of due) {
      if (results) {
        const r = results[pi.id];
        if (!r) continue; // over the per-call cap: next run
        if (r.problem) {
          const title = r.known ? "Stripe payment needs a look" : "Stripe payment with no record in admin";
          if (!(await telegram(env, stripePaymentText(pi, title, r)))) continue;
        }
        seen[`pi:${pi.id}`] = now;
        changed = true;
      } else if (now - pi.created * 1000 >= STRIPE_UNCHECKED_ALERT_MS && !(`unchecked:${pi.id}` in seen)) {
        // Admin isn't answering: say what Stripe took; the normal check still
        // runs once admin is back (different key).
        const text = stripePaymentText(pi, "Stripe payment I couldn't check: admin isn't answering", null);
        if (await telegram(env, text)) {
          seen[`unchecked:${pi.id}`] = now;
          changed = true;
        }
      }
    }
  }

  if (changed) await env.STATE.put("stripeSeen", JSON.stringify(seen));
  return outcome;
}

async function run(env) {
  // state: { [id]: { fails: number, since: ISO, alerted: boolean } }
  const prev = (await env.STATE.get("down", "json")) || {};
  const next = {};
  const t0 = Date.now();
  const sale = await saleFeed(env);
  const saleFeedCheck = { id: "admin-sale-feed", url: SALE_FEED_URL, fix: CODEX.admin };
  const t1 = Date.now();
  const stripe = await stripeWatch(env);
  const stripeCheck = { id: "stripe-watch", url: STRIPE_CHECK_URL, fix: CODEX.admin };
  const results = await Promise.all([
    { c: saleFeedCheck, r: { ...sale.check, ms: t1 - t0 } },
    { c: stripeCheck, r: { ...stripe, ms: Date.now() - t1 } },
    ...[...CHECKS, ...sale.probes].map(async (c) => ({ c, r: await probe(c) })),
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
