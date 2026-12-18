# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

```bash
npm run dev      # Start development server
npm run build    # Production build
npm run start    # Start production server
npm run lint     # Run ESLint
```

## Stack

- **Next.js 16.2.3** with App Router — see `node_modules/next/dist/docs/` for version-specific APIs
- **React 19.2.4**
- **Tailwind CSS v4** — uses `@import "tailwindcss"` and `@theme inline {}` blocks in CSS, not `tailwind.config.js`. Design tokens are defined via CSS custom properties in `app/globals.css`.
- **TypeScript 5** with strict mode; path alias `@/*` maps to the project root

## Architecture

The project is in early development — currently a thin scaffold on top of create-next-app.

```
app/            # Next.js App Router (all routes live here)
  layout.tsx    # Root layout: base HTML structure (no font loader — brand fonts self-hosted via @font-face)
  globals.css   # Tailwind import + CSS custom properties for theming
  page.tsx      # Home route
public/         # Static assets
  Fonts/        # Cartograph, DM Sans, HKGrotesk (self-hosted)
  Icons/        # SVG travel icons (Car Surf, Globe, Heart, People, Pin, Snorkle)
  Logos/        # Brand logo variants (Clover)
  Emojis/       # Custom emoji assets
  brandkitGuideLines/
  Instagram-Highlights/
```

## Brand Assets

Self-hosted fonts live in `public/Fonts/`. When adding typography, prefer the brand fonts (Cartograph CF, DM Sans, HK Grotesk) by referencing them via `@font-face` in `globals.css` rather than pulling from Google Fonts.

## Styling Foundation

All brand tokens live in `app/globals.css` as CSS custom properties and are exposed to Tailwind via `@theme inline {}`. Sources: `public/brandkitGuideLines/ImHereTravels_BrandGuidelines.pdf` + Figma web style guide (file `kch1q9WkGZSyxgBzuQGPno`, node `32:7450` — the Figma node is the authoritative web implementation spec; PDF values are poster-scale).

Light-only; **do not add a `prefers-color-scheme: dark` block** — brand defines no dark theme.

### Colors (Tailwind utilities)

Primary: `crimson-red` `#EF3340`, `light-red` `#FF585D`, `midnight` `#1C1F2A`, `grey` `#959595`, `light-grey` `#F2F0EE`, `dark-gray` `#505050`, plus `white`/`black`.
Secondary: `royal-purple`, `light-purple`, `spring-green`, `light-green`, `vivid-orange`, `light-orange`, `sunglow-yellow`, `light-yellow`.
Semantic aliases: `background` (white), `foreground` (midnight).

### Fonts

- `font-display` → **Cartograph CF** (H1, H2, tagline, large display)
- `font-sans` → **HK Grotesk** (H3–H6, subheads)
- `font-body` → **DM Sans** (body copy, CTAs, URLs) — also the default `<body>` font

### Type scale

Desktop + mobile tokens are exposed separately. Apply responsively:

```tsx
<h1 className="font-display text-h1-mobile md:text-h1-desktop">…</h1>
<p  className="font-body text-b2-mobile md:text-b2-desktop">…</p>
```

Available: `text-h1-{desktop,mobile}` … `text-h6-{desktop,mobile}`, `text-b1`, `text-b2-{desktop,mobile}`, `text-b4-{desktop,mobile}`. Each bundles size + line-height + letter-spacing + font-weight per Tailwind v4's `--text-*--line-height` conventions.

H1/H2 are Cartograph CF Bold; H3–H6 are HK Grotesk Bold (weight 700); B1/B2/B4 are DM Sans Medium (weight 500).

### Shadows

`shadow-xxsmall`, `shadow-xsmall`, `shadow-small`, `shadow-medium`, `shadow-large`, `shadow-xlarge`, `shadow-xxlarge`.

### Radii

`rounded-sm` (8px), `rounded-md` (16px), `rounded-lg` (24px).

### When extending

- New tokens go in `globals.css` only — there is no `tailwind.config.js`.
- Add the CSS var to `:root`, then mirror it inside `@theme inline {}` so Tailwind generates the utility.
- Verify against the Figma node `32:7450` first, then the PDF.

## Analytics / tracking

Any new interactive element worth knowing about in GA4 (a click, a form
submit, a conversion) must call `trackEvent()` from `lib/analytics/track.ts` —
never rely on adding a new GTM trigger that matches on click text, CSS
classes, or other DOM structure. That pattern breaks silently the next time
the component is redesigned (see `docs/tracking-plan.md` for the incident
that motivated this rule). Check `docs/tracking-plan.md` first for an
existing event name before adding a new one.

### GTM container reference (GTM-K29G5GPR / GA4 G-PB15VYT2VL)

Shared with `admin.imheretravels.com/reservation-booking-form` — same
container, same GA4 property. Current tags/triggers/variables, rebuilt
2026-08-03 off the `contact_click` / `form_submission` dataLayer contract
(Calendly tag added in container Version 3, published 2026-11-06):

| Tag | Trigger | Condition |
| --- | --- | --- |
| Google Analytics Tag *(base config, don't touch)* | Initialization - All Pages | — |
| GA4 Event - Phone Clicks | Phone Clicks Trigger | Custom Event `contact_click`, `{{DLV - Contact Method}}` equals `phone` |
| GA4 Event - Mail Clicks | Mail Clicks Trigger | Custom Event `contact_click`, `{{DLV - Contact Method}}` equals `email` |
| GA4 Event - Messenger Link Clicks | Messenger Link Clicks Trigger | Custom Event `contact_click`, `{{DLV - Contact Method}}` equals `messenger` |
| GA4 Event - WhatsApp Clicks | WhatsApp Clicks Trigger | Custom Event `contact_click`, `{{DLV - Contact Method}}` equals `whatsapp` |
| GA4 Event - Calendly Clicks | Calendly Clicks Trigger | Custom Event `contact_click`, `{{DLV - Contact Method}}` equals `calendly`. Sends GA4 event `calendly_click` with parameter `click_location` = `{{DLV - Click Location}}` |
| GA4 Event - Form Submissions | Form Submissions Trigger | Custom Event `form_submission`, All Custom Events (no condition — differentiate by the `form_name` event parameter, not the trigger) |
| GA4 - Reservation Confirmed | reservation_confirmed | Custom Event `reservation_confirmed` (pushed by the admin reservation form once the reservation fee is paid; "reservation" = fee paid, "booking" = tour fully paid). Sends GA4 event `reservation_confirmed` with `payment_id` = `{{DLV - Payment ID}}`, `value` = `{{DLV - Value}}` (reservation fee paid) and `currency` = `{{DLV - Currency}}` (always `GBP`; without it GA4 showed USD). Marked as a key event in GA4. Added 2026-11-13; value/currency added 2026-11-17 (admin 1e870db) |

Six Data Layer Variables back the conditions above, all Version 2:
`DLV - Payment ID` (reads `payment_id`), `DLV - Value` (reads `value`),
`DLV - Currency` (reads `currency`),
`DLV - Contact Method` (reads `method`), `DLV - Form Name` (reads
`form_name`) and `DLV - Click Location` (reads `location`, e.g.
`work_with_us_host` / `_affiliate` / `_supplier` / `_closing` /
`_<type>_success` on /work-with-us).

`form_name` values in use: `contact_us` (/contact-us form, then
`/message-sent`), `tour_enquiry` ("Inquire now" on sale cards and tour pages,
then `/enquiry-sent`), `personalized_tours`, `newsletter`.

**Meta pixel 1763037730995774** (added 2026-11-12) runs from two Custom HTML
tags in this container, not from code: "Meta Pixel - Base" (All Pages +
Custom Event `consent_granted`, which the cookie banner pushes on Accept) and
"Meta Pixel - PageView (page change)" (History Change where History Source
matches `pushState|popstate`; Next.js calls replaceState on every load, so an
unfiltered History Change double-counts). Both need `ad_storage` consent. The
ad agency (WaveX) counts conversions by URL: `/enquiry-sent`,
`/message-sent` and `admin.imheretravels.com/reservation-booking-form/booking-confirmed`.
Never change these two tags: WaveX's live campaign is built on the PageView.

**Meta events (agreed with WaveX 2026-11-19).** Lead (`form_submission`,
`form_name` = `tour_enquiry`), Contact (`form_name` = `contact_us`),
InitiateCheckout (`sale_claim_success`, Black Friday holds) and Purchase
(`reservation_confirmed`, value + GBP) fire once per action, from separate
GTM tags that need `ad_storage` consent like the PageView. Each of those
pushes carries `event_id` (the enquiry, hold or stripePayments doc id, sent
to Meta as eventID) and `tour_name` where there is a tour (none on contact).

The Base tag sets `fbq.allowDuplicatePageViews = true` (container Version 6,
2026-11-16). Never remove it: Meta's pixel sends only one PageView per page
load and silently drops the rest, and all three conversion URLs above are
reached without a reload. Without it, GTM Preview still shows the page-change
tag as "Fired" but nothing reaches Meta, so test changes in DevTools Network
(filter `facebook.com/tr`, look for `ev=PageView` with the right `dl`), not
in Tag Assistant alone.

**UTMs on leads.** `UtmCapture` (root layout) reads `utm_source`,
`utm_medium`, `utm_campaign`, `utm_term`, `utm_content` from the landing URL
(`lib/analytics/utm-client.ts`). The enquiry and contact forms send them, the
API routes re-clean them (`lib/analytics/utm.ts`) and save them on the
enquiry as `source.utm` and in the team email. They are kept in memory,
which needs no consent and covers the in-app path to the form, and also in
sessionStorage (survives a reload) only when cookies are accepted.
Links to the admin booking form get the visit's UTMs added as they are
followed (`withUtm()`: a document click listener in `UtmCapture`, plus the
Black Friday auto-redirect in `useSaleBooking`); a link that already has any
`utm_*` is left alone. The admin form saves them on the reservation
(`stripePayments` doc, field `utm`). Admin → Enquiries shows them as
"Campaign (UTM)".

**Cookie-free visit counter (2026-11-26).** GA4 and the Meta pixel only see
visitors who accept cookies, so `VisitCounter` (root layout) posts to
`/api/visit` whatever the cookie choice. It sets no cookies and stores nothing
on the device (in-memory state, one page load). The route keeps only hourly
totals in Firestore `siteVisitStats`: one doc per UTC hour (`hour`), UTM source
and UTM campaign, with `day` = the Manila date, since the Meta ad account and
GA4 report in Manila time (docs from before 27 Nov 2026 have no `hour` and a
UK-time `day`). Admin shows them in Reports → Website visits. Counters:
`visits`, `saleVisits` (viewed the sale page), `saleThenTour` (then opened a
tour page) and `saleSeconds` / `saleTimed` (average time on the
sale page). No IP, user agent or URL is stored. Writes happen only on Vercel
production (elsewhere the route logs `[visit] would count`), only from
imheretravels.com pages, and automated browsers (`navigator.webdriver`) and
bot user agents are skipped. To test locally with DevTools automation, override
`navigator.webdriver` to false first.

**External landing pages on the counter (2026-12-18).** WaveX's
trips.imheretravels.com/philippines/ (their own hosting) posts to `/api/visit`
with `p: "philippines"` and events `page_view`, `reserve_click`, `page_time`
(`LANDING_PAGES` in the route). Those go in separate docs with `page` set, so
they never mix with this site's counts; admin's Website visits report has a
page switcher. A new landing page needs its key added in the route and in
admin's `VISIT_PAGES` (`src/types/website-visits.ts`).

**Phone numbers on leads.** The enquiry and contact forms use `PhoneField`
(`app/components/global/PhoneField.tsx`): a country code dropdown with flags,
UK and Ireland first, defaulting to the visitor's country from `/api/geo`
(Vercel's `x-vercel-ip-country`; UK when unknown). The team follows up on
WhatsApp, so the number is required and sent as E.164 (`+447911123456`); the
API routes reject anything else (`normalizePhone` in `lib/phone.ts`). The
admin booking form's WhatsApp picker follows the same order and default.

**Server events in Meta Events Manager are expected.** They come from
Meta's own "Conversions API with Meta", which Meta connects from its side and
which copies the pixel's browser events (confirmed with WaveX 2026-11-13).
We have no Conversions API of our own, and nothing needs deduplicating.

GTM only loads when `NEXT_PUBLIC_GTM_ID` is set (off in local dev). Production
builds on Vercel fail on purpose without it (`next.config.ts`, same in admin),
since a build without it silently drops GTM, the cookie banner and the pixel
(happened after the hosting move, 2026-11-23). To test a
tag in Tag Assistant Preview locally, put `NEXT_PUBLIC_GTM_ID=GTM-K29G5GPR`
in a gitignored `.env.local`, accept analytics in the cookie banner, and
remove the file afterwards so local clicks stay out of GA4.

**When adding a new feature that should be tracked:** check the table above
first — if it's a contact click or a form submit, the trigger/tag likely
already exists and you just need the right `method`/`form_name` value (see
`docs/tracking-plan.md`). If it's a genuinely new interaction type (not a
contact click or form submit), flag to August that a new GTM trigger + tag
pair needs to be built by hand in the GTM UI following this same pattern —
Claude can prep the exact event name and config but cannot publish to the
live container.
