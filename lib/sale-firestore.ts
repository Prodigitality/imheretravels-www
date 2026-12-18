/**
 * Server-side loader for a sale page (`saleEvents` collection).
 *
 * Builds everything the page needs in one pass: the sale config, each tour's
 * presentation data (cover, labels, reservation fee) and an initial public
 * availability snapshot. Holder data on the inventory docs (holdId, email,
 * payment ids) is read only to derive a public slot state and never leaves this
 * module. The client then refreshes availability from the admin public API.
 *
 * Firebase is imported lazily so a missing/invalid service account surfaces as
 * a `{ kind: "unavailable" }` result (the page renders an empty state) rather
 * than a module-evaluation crash.
 */

import { cache } from "react";
import type {
  PublicSlot,
  PublicSlotState,
  PublicTourAvailability,
  SaleCheckoutMode,
  SaleDiscountModel,
  SalePageData,
  SalePageTour,
  SalePaymentTerms,
  SaleStatus,
  SaleVisibility,
} from "@/lib/sale/types";
import { datedSalePrice, slotDiscountGBP } from "@/lib/sale/ladder";
// Type-only: erased at build, so it doesn't evaluate firebase-admin eagerly.
import type { TourCardPresentation } from "@/lib/tours-firestore";

const SALE_COLLECTION = "saleEvents";
const INVENTORY_SUBCOLLECTION = "inventory";
const FALLBACK_IMAGE = "/figma/tour-philippines-sunrise.png";

type RawDoc = Record<string, unknown>;

export type SaleLoadResult =
  | { kind: "ok"; sale: SalePageData }
  | { kind: "not_found" }
  | { kind: "unavailable" };

function toMs(v: unknown): number | null {
  const ts = v as { toMillis?: () => number } | null | undefined;
  if (ts && typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function toIso(v: unknown): string | null {
  const ms = toMs(v);
  return ms === null ? null : new Date(ms).toISOString();
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const STATUSES: SaleStatus[] = ["draft", "live", "paused", "ended"];

/** Mirrors the admin's parseDiscountModel: anything unknown is tiered. */
function discountModelOf(raw: unknown): SaleDiscountModel {
  const r = (raw ?? {}) as RawDoc;
  const pct = num(r.percent);
  return r.type === "percent" && pct > 0 && pct <= 100 ? { type: "percent", percent: pct } : { type: "tiered" };
}

/** Mirrors the admin: only "private" is private; anything else (or missing) is public. */
export function visibilityOf(raw: unknown): SaleVisibility {
  return raw === "private" ? "private" : "public";
}

/** Fixed deposit + balance date, or null when unset or malformed (then the usual fee and instalments apply). */
export function paymentTermsOf(raw: unknown): SalePaymentTerms | null {
  const r = (raw ?? null) as RawDoc | null;
  if (!r || typeof r !== "object") return null;
  const depositGBP = num(r.depositGBP, NaN);
  const balanceDueDate = str(r.balanceDueDate);
  if (!(depositGBP > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(balanceDueDate)) return null;
  return { depositGBP, balanceDueDate };
}

/** Same rule as the admin: held/paying with a future heldUntil → on hold. */
function publicState(slot: RawDoc, nowMs: number): PublicSlotState {
  const status = slot.status;
  if (status === "sold") return "sold";
  if (status === "held" || status === "paying") {
    return (toMs(slot.heldUntil) ?? 0) > nowMs ? "on_hold" : "available";
  }
  return "available";
}

function isSaleOpen(status: SaleStatus, startMs: number | null, endMs: number | null, now: number) {
  if (status !== "live") return false;
  if (startMs !== null && now < startMs) return false;
  if (endMs !== null && now >= endMs) return false;
  return true;
}

/**
 * Public slot states and prices. Like the admin availability API, prices
 * follow the tour's live price: an unsold slot costs `liveOriginal − discount`
 * (never below 0); sold slots keep the price they were sold at. Without a live
 * price the stored snapshot is used.
 */
export function toPublicTourAvailability(
  tourPackageId: string,
  rawSlots: unknown,
  nowMs: number,
  liveOriginal: number | null = null,
): PublicTourAvailability {
  const slots: PublicSlot[] = (Array.isArray(rawSlots) ? (rawSlots as RawDoc[]) : [])
    .map((s) => {
      const state = publicState(s, nowMs);
      const pct = num(s.discountPct);
      const stored = { discountGBP: num(s.discountGBP), ...(pct > 0 ? { discountPct: pct } : {}) };
      const live = state !== "sold" && liveOriginal !== null;
      // A percent slot's £ follows the live price too.
      const discountGBP = live ? slotDiscountGBP(liveOriginal, stored) : stored.discountGBP;
      const salePrice = live ? datedSalePrice(liveOriginal, stored) : num(s.salePrice);
      return { index: num(s.index), salePrice, ...stored, discountGBP, state };
    })
    .sort((a, b) => a.index - b.index);
  const free = slots.filter((s) => s.state === "available");
  return {
    tourPackageId,
    slots,
    left: free.length,
    onHold: slots.filter((s) => s.state === "on_hold").length,
    nextPrice: free[0]?.salePrice ?? null,
  };
}

/**
 * Whether the site-wide Black Friday nav item and promo strip should show:
 * only while a sale is public (live or paused, and not link-only), linking to
 * its page at the slug set in admin. A private sale (link only, e.g. for an
 * Instagram-only promo) never shows here, nor on tour pages. Draft or ended hides them, so the nav never links to a
 * 404. "Ended" includes a sale whose end time has passed while its status is
 * still live or paused: the sale page already treats that as ended and
 * redirects away, and tour pages must go back to regular prices. Errors hide
 * them too.
 */
export const getPublicSalePath = cache(async (): Promise<string | null> => {
  try {
    const { adminDb } = await import("@/lib/firebase-admin");
    // No limit: a private sale must not crowd a public one out of the result.
    const q = await adminDb.collection(SALE_COLLECTION).where("status", "in", ["live", "paused"]).get();
    const now = Date.now();
    const doc = q.docs.find((d) => {
      if (visibilityOf(d.get("visibility")) === "private") return false;
      const endMs = toMs(d.get("endAt"));
      return endMs === null || now < endMs;
    });
    return doc ? `/${str(doc.get("slug"))}` : null;
  } catch (e) {
    console.error("[sale] promo state lookup failed", e);
    return null;
  }
});

/** Tours with sale places left in the open sale, for the nav's Sale tag. Errors count as none. */
export const getOpenSaleTourSlugs = cache(async (): Promise<string[]> => {
  try {
    const { adminDb } = await import("@/lib/firebase-admin");
    // Filtered in code: a private (link-only) sale never tags nav tours.
    const q = await adminDb.collection(SALE_COLLECTION).where("status", "==", "live").get();
    const doc = q.docs.find((d) => visibilityOf(d.get("visibility")) !== "private");
    if (!doc || !isSaleOpen("live", toMs(doc.get("startAt")), toMs(doc.get("endAt")), Date.now())) return [];
    const inventory = await doc.ref.collection(INVENTORY_SUBCOLLECTION).get();
    const withPlaces = new Set(
      inventory.docs
        .filter((d) => ((d.get("slots") as { status?: string }[]) ?? []).some((s) => s.status !== "sold"))
        .map((d) => d.id),
    );
    return ((doc.get("tours") as RawDoc[]) ?? [])
      .filter((t) => withPlaces.has(str(t.tourPackageId)))
      .map((t) => str(t.tourSlug))
      .filter(Boolean);
  } catch (e) {
    console.error("[sale] nav tour lookup failed", e);
    return [];
  }
});

/** The sale page an Extra link forwards to, if `slug` is one. Errors count as no. */
export async function getSaleRedirectPath(slug: string): Promise<string | null> {
  try {
    const { adminDb } = await import("@/lib/firebase-admin");
    const q = await adminDb.collection(SALE_COLLECTION).where("redirectSlugs", "array-contains", slug).limit(1).get();
    return q.empty ? null : `/${str(q.docs[0]!.get("slug"))}`;
  } catch (e) {
    console.error("[sale] redirect lookup failed", e);
    return null;
  }
}

/** Where the sale page sends visitors while the sale is draft or ended, if set. */
export async function getSaleFallbackUrl(slug: string): Promise<string | null> {
  try {
    const { adminDb } = await import("@/lib/firebase-admin");
    const q = await adminDb.collection(SALE_COLLECTION).where("slug", "==", slug).limit(1).get();
    return q.empty ? null : str(q.docs[0]!.get("fallbackUrl")) || null;
  } catch (e) {
    console.error("[sale] fallback lookup failed", e);
    return null;
  }
}

/** Cached per request so generateMetadata and the page share one read. */
export const getSalePageData = cache(async (slug: string): Promise<SaleLoadResult> => {
  return loadSale("slug", slug, { allowDraft: false });
});

/** The public sale narrowed to one tour, for its tour page. Null if it isn't in one. */
export async function getTourSaleOffer(tourSlug: string): Promise<SalePageData | null> {
  const path = await getPublicSalePath();
  if (!path) return null;
  const result = await getSalePageData(path.slice(1));
  if (result.kind !== "ok") return null;
  const { sale } = result;
  const tour = sale.tours.find((t) => t.tourSlug === tourSlug);
  if (!tour) return null;
  return {
    ...sale,
    tours: [tour],
    availability: {
      ...sale.availability,
      tours: sale.availability.tours.filter((t) => t.tourPackageId === tour.tourPackageId),
    },
  };
}

/**
 * Private preview (admin "Preview" link): finds the sale by its secret
 * preview token, in any status, draft included. The page renders it noindex
 * with booking disabled.
 */
export const getSalePreviewData = cache(async (token: string): Promise<SaleLoadResult> => {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return { kind: "not_found" };
  return loadSale("previewToken", token, { allowDraft: true });
});

async function loadSale(
  field: "slug" | "previewToken",
  value: string,
  opts: { allowDraft: boolean },
): Promise<SaleLoadResult> {
  const slug = field === "slug" ? value : "";
  try {
    const { adminDb } = await import("@/lib/firebase-admin");
    const q = await adminDb.collection(SALE_COLLECTION).where(field, "==", value).limit(1).get();
    if (q.empty) return { kind: "not_found" };
    const doc = q.docs[0]!;
    const raw = doc.data() as RawDoc;

    const status = STATUSES.includes(raw.status as SaleStatus)
      ? (raw.status as SaleStatus)
      : "draft";
    if (status === "draft" && !opts.allowDraft) return { kind: "not_found" };

    const rawTours = (Array.isArray(raw.tours) ? (raw.tours as RawDoc[]) : [])
      .filter((t) => typeof t.tourPackageId === "string" && t.tourPackageId)
      .sort((a, b) => num(a.order) - num(b.order));

    const [invSnap, presentation] = await Promise.all([
      doc.ref.collection(INVENTORY_SUBCOLLECTION).get(),
      import("@/lib/tours-firestore")
        .then((m) =>
          m.getTourCardPresentationByIds(
            rawTours.map((t) => str(t.tourPackageId)),
            Object.fromEntries(
              rawTours.map((t) => [str(t.tourPackageId), Array.isArray(t.excludedDates) ? (t.excludedDates as string[]) : []]),
            ),
          ),
        )
        .catch((e) => {
          console.error("[sale] tour presentation lookup failed", e);
          return {} as Record<string, TourCardPresentation>;
        }),
    ]);

    const now = Date.now();
    const slotsById = new Map(invSnap.docs.map((d) => [d.id, d.get("slots") as unknown]));

    const tours: SalePageTour[] = rawTours.map((t) => {
      const id = str(t.tourPackageId);
      const p = presentation[id];
      return {
        tourPackageId: id,
        tourSlug: p?.slug || str(t.tourSlug),
        // Card title is the tour's current name (falls back to the saved snapshot).
        displayName: p?.name || str(t.tourName) || str(t.displayName) || "Tour",
        tourName: str(t.tourName) || p?.name || "",
        // Live "from" price (cheapest upcoming sale date's price), stored snapshot as fallback.
        originalPrice: p?.originalPrice ?? num(t.originalPrice),
        pricesVary: p?.pricesVary ?? false,
        excludedDates: p?.excludedDates ?? [],
        dates: p?.dates ?? [],
        coverImage: str(t.coverImage) || p?.coverImage || FALLBACK_IMAGE,
        order: num(t.order),
        durationLabel: p?.durationLabel ?? "",
        routeLabel: p?.routeLabel ?? "",
        depositGBP: p?.depositFrom ?? null,
        depositVaries: p?.depositVaries ?? false,
        hasDetailsPage: p?.published ?? false,
      };
    });

    const startAt = toIso(raw.startAt);
    const endAt = toIso(raw.endAt);
    const hero = (raw.hero ?? {}) as RawDoc;
    const seo = (raw.seo ?? {}) as RawDoc;

    return {
      kind: "ok",
      sale: {
        saleId: doc.id,
        slug: str(raw.slug, slug),
        name: str(raw.name, "Black Friday Sale"),
        status,
        startAt,
        endAt,
        holdMinutes: num(raw.holdMinutes, 15) || 15,
        checkoutMode: (raw.checkoutMode === "manual" ? "manual" : "auto") as SaleCheckoutMode,
        discountModel: discountModelOf(raw.discountModel),
        visibility: visibilityOf(raw.visibility),
        paymentTerms: paymentTermsOf(raw.paymentTerms),
        hero: {
          title: str(hero.title) || str(raw.name, "Black Friday Sale"),
          subtitle: str(hero.subtitle),
          bannerUrl: str(hero.bannerUrl) || undefined,
          mobileBannerUrl: str(hero.mobileBannerUrl) || undefined,
        },
        seo: {
          title: str(seo.title) || undefined,
          description: str(seo.description) || undefined,
          ogImage: str(seo.ogImage) || undefined,
        },
        tours,
        availability: {
          saleId: doc.id,
          status,
          isOpen: isSaleOpen(status, toMs(raw.startAt), toMs(raw.endAt), now),
          serverNow: new Date(now).toISOString(),
          tours: tours.map((t) =>
            toPublicTourAvailability(
              t.tourPackageId,
              slotsById.get(t.tourPackageId),
              now,
              presentation[t.tourPackageId]?.originalPrice ?? null,
            ),
          ),
        },
      },
    };
  } catch (e) {
    console.error("[sale] failed to load sale page data", e);
    return { kind: "unavailable" };
  }
}
