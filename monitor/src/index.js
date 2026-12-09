// Uptime monitor for www + admin. Runs every minute (Cron Trigger).
// Sends one Telegram message when a check goes down and one when it recovers.
// Which checks are currently down is kept in KV (key "down").

const CHECKS = [
  { id: "www-home", url: "https://www.imheretravels.com/" },
  { id: "www-tours", url: "https://www.imheretravels.com/tours" },
  // /reviews renders per request and reads Firestore every time, so it is the
  // canary for Firebase/GCP problems (e.g. billing suspension).
  { id: "www-reviews", url: "https://www.imheretravels.com/reviews" },
  { id: "admin-home", url: "https://admin.imheretravels.com/" },
  { id: "admin-api", url: "https://admin.imheretravels.com/api/public/geo" },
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
  '<a href="https://console.cloud.google.com/billing">GCP billing</a>';

async function run(env) {
  // state: { [id]: { fails: number, since: ISO, alerted: boolean } }
  const prev = (await env.STATE.get("down", "json")) || {};
  const next = {};
  const results = await Promise.all(CHECKS.map(async (c) => ({ c, r: await probe(c) })));
  const messages = [];

  for (const { c, r } of results) {
    console.log(`${r.ok ? "OK  " : "FAIL"} ${c.id} ${r.ms}ms ${r.reason || ""}`);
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
            (r.snippet ? `\n<i>${esc(r.snippet)}</i>` : ""),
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
      await telegram(env, "✅ iht-monitor test message: alerts are wired up." + LINKS);
      return new Response("sent\n");
    }
    if (pathname === "/") return Response.json(await run(env));
    return new Response("not found\n", { status: 404 });
  },
};
