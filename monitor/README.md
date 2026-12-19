# iht-monitor

Cloudflare Worker that checks www + admin every minute and sends Telegram
alerts (🔴 down after 2 failed runs, 🟢 on recovery). Not part of the Next.js
app; deployed separately to the accounts@prodigitality.net Cloudflare account.

- URL: https://iht-monitor.lucky-mud-7121.workers.dev (404 without `?key=`)
- `/test?key=TEST_KEY` sends a test message; `/?key=TEST_KEY` runs checks now
- Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TEST_KEY`
- GCP console / gcloud: sign in as bella@imheretravels.com or amer@imheretravels.com
  (the only owners of prod `imheretravels-a3f81`)
- State: KV namespace `STATE` (key `down`)
- Also checks: GCP + Firebase status feeds (active incidents on products we use)
  and prod billing (`imheretravels-a3f81`) via optional secret `GCP_SA_KEY`
  (service account with roles/browser only)
- Sale alerts: relays admin `/api/monitor/sale-feed` (secret `SALE_MONITOR_KEY`,
  same value as admin's Vercel env). KV key `saleSeen`.
- Stripe (optional secret `STRIPE_READ_KEY`, a restricted read-only live key):
  problem alerts get the payment's Stripe details, and every run lists
  successful payments from the last 3 h and asks admin
  `/api/monitor/stripe-check` whether it has a record of each. Unknown payments
  (Payment Links, Dashboard charges, failed webhooks) and paid reservations
  without a booking are sent once. Fully refunded payments are skipped.
  KV key `stripeSeen`.

```bash
cd monitor
npm install
npx wrangler login     # accounts@prodigitality.net
npx wrangler deploy
npx wrangler tail      # live logs
```

The bot can only message a chat that has pressed Start on
@iht_site_monitor_bot (otherwise Telegram returns "chat not found").
Edit the CHECKS list in src/index.js to add or remove URLs.
Pipeline test: change made from Codex on mobile.
