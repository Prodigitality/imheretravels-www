/**
 * Firestore-backed tour review data layer (`tourReviews` collection).
 *
 * Reads (public site) return `PublicReview` — never the private booking
 * identifiers stored on the doc. Writes (submission route) go through
 * `createReview`, guarded by `hasReviewForBooking` for dedup.
 *
 * Query strategy: we use equality-only filters (no `orderBy`) and sort in
 * memory, so no Firestore composite indexes are required. Per-tour review
 * volume is low; the hub caps its scan. Reads are wrapped in React `cache()`
 * so one Firestore read serves the whole request/build.
 *
 * Server-only (imports firebase-admin). Never import from a client component.
 */

import { cache } from "react";
import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { isExternalSource, REVIEW_CATEGORIES } from "@/types/review";
import {
  getActiveTourSlugById,
  getAllTourSlugs,
  getCurrentSlugForPreviousSlug,
} from "@/lib/tours-firestore";
import type {
  CategoryAggregate,
  CategoryRatings,
  PublicReview,
  ReviewAggregate,
  ReviewVideo,
} from "@/types/review";

const REVIEWS_COLLECTION = "tourReviews";
const HUB_SCAN_LIMIT = 500;

type RawDoc = Record<string, any>;

function toMillis(v: unknown): number {
  if (v && typeof (v as Timestamp).toMillis === "function") {
    return (v as Timestamp).toMillis();
  }
  return typeof v === "number" ? v : 0;
}

/** Keep only known category keys with a 1–5 numeric value; undefined if none. */
function toCategoryRatings(raw: unknown): CategoryRatings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: CategoryRatings = {};
  for (const { key } of REVIEW_CATEGORIES) {
    const v = (raw as Record<string, unknown>)[key];
    const n = typeof v === "number" ? v : Number(v);
    if (Number.isFinite(n) && n >= 1 && n <= 5) out[key] = Math.round(n);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Project a raw Firestore review doc to the client-safe shape. */
function toPublicReview(id: string, raw: RawDoc): PublicReview {
  return {
    id,
    tourSlug: raw.tourSlug ?? "",
    tourName: raw.tourName ?? "",
    rating: typeof raw.rating === "number" ? raw.rating : Number(raw.rating) || 5,
    categoryRatings: toCategoryRatings(raw.categoryRatings),
    title: raw.title || undefined,
    bodyMarkdown: raw.bodyMarkdown ?? raw.body ?? "",
    reviewerFirstName: raw.reviewerFirstName ?? "",
    reviewerLocation: raw.reviewerLocation || undefined,
    reviewerCountryEmoji: raw.reviewerCountryEmoji || undefined,
    reviewerAvatar: raw.reviewerAvatar || undefined,
    photos: Array.isArray(raw.photos) && raw.photos.length ? raw.photos : undefined,
    videos: Array.isArray(raw.videos) && raw.videos.length ? raw.videos : undefined,
    verified: raw.verified === true,
    createdAt: toMillis(raw.createdAt),
    displayDate: raw.displayDate || undefined,
    source: raw.source ?? "user",
    externalTourId: raw.externalTourId || undefined,
    externalUrl: raw.externalUrl || undefined,
    externalReply: raw.externalReply || undefined,
  };
}

/**
 * Where a review's tour name should link, or undefined when the tour has no
 * live page any more.
 *
 * A review keeps its tour's id, slug and name after the tour is deleted or
 * archived (reviews are never removed with the tour), but /tours/{slug} only
 * exists for active tours. Resolution order: the tour id (follows renames),
 * then the stored slug if an active tour still uses it, then a previous slug
 * that redirects to an active tour.
 */
async function resolveTourHref(raw: RawDoc): Promise<string | undefined> {
  const tourId = typeof raw.tourId === "string" ? raw.tourId : "";
  const tourSlug = typeof raw.tourSlug === "string" ? raw.tourSlug : "";
  const [slugById, activeSlugs] = await Promise.all([
    getActiveTourSlugById(),
    getAllTourSlugs(),
  ]);
  if (tourId && slugById[tourId]) return `/tours/${slugById[tourId]}`;
  if (!tourSlug) return undefined;
  if (activeSlugs.includes(tourSlug)) return `/tours/${tourSlug}`;
  const current = await getCurrentSlugForPreviousSlug(tourSlug);
  return current ? `/tours/${current}` : undefined;
}

/** Project review docs and attach each one's live tour link. */
async function toPublicReviews(
  docs: FirebaseFirestore.QueryDocumentSnapshot[],
): Promise<PublicReview[]> {
  return Promise.all(
    docs.map(async (d) => {
      const raw = d.data();
      const review = toPublicReview(d.id, raw);
      const tourHref = await resolveTourHref(raw);
      return tourHref ? { ...review, tourHref } : review;
    }),
  );
}

/** Newest first: real timestamps sort by createdAt; migrated rows fall back to 0. */
function byNewest(a: PublicReview, b: PublicReview): number {
  return b.createdAt - a.createdAt;
}

/**
 * Slugs whose reviews belong on this tour's page: its own, plus those of tours
 * merged into it in the admin (tourPackages `mergedTours`).
 */
const reviewSlugsFor = cache(async (tourSlug: string): Promise<string[]> => {
  const slugs = new Set([tourSlug]);
  try {
    const snap = await adminDb
      .collection("tourPackages")
      .where("slug", "==", tourSlug)
      .limit(5)
      .get();
    for (const d of snap.docs) {
      const data = d.data();
      if (data.mergedInto) continue;
      for (const m of Array.isArray(data.mergedTours) ? data.mergedTours : []) {
        if (m && typeof m.slug === "string" && m.slug) slugs.add(m.slug);
      }
    }
  } catch (error) {
    console.error("[reviews] merged-tour lookup failed:", error);
  }
  return [...slugs];
});

/** Published reviews for one tour (and tours merged into it), newest first. */
export const getReviewsForTour = cache(
  async (tourSlug: string): Promise<PublicReview[]> => {
    if (!tourSlug) return [];
    const slugs = await reviewSlugsFor(tourSlug);
    const snaps = await Promise.all(
      slugs.map((slug) =>
        adminDb
          .collection(REVIEWS_COLLECTION)
          .where("tourSlug", "==", slug)
          .where("status", "==", "published")
          .get(),
      ),
    );
    const seen = new Set<string>();
    const docs = snaps.flatMap((snap) => snap.docs).filter((d) => {
      if (seen.has(d.id)) return false;
      seen.add(d.id);
      return true;
    });
    return (await toPublicReviews(docs)).sort(byNewest);
  },
);

/** Average + count over a set of reviews (no source filtering). */
export function computeReviewAggregate(reviews: PublicReview[]): ReviewAggregate {
  if (reviews.length === 0) return { average: 0, count: 0 };
  const sum = reviews.reduce((acc, r) => acc + (r.rating || 0), 0);
  return {
    average: Math.round((sum / reviews.length) * 10) / 10,
    count: reviews.length,
  };
}

/**
 * Per-category averages across a set of reviews. Only reviews that actually
 * carry a score for a category count toward it; categories with no data are
 * dropped. External reviews never have `categoryRatings`, so they fall out
 * naturally (no source filter needed).
 */
export function computeCategoryAggregates(
  reviews: PublicReview[],
): CategoryAggregate[] {
  return REVIEW_CATEGORIES.map(({ key, label }) => {
    let sum = 0;
    let count = 0;
    for (const r of reviews) {
      const v = r.categoryRatings?.[key];
      if (typeof v === "number") {
        sum += v;
        count += 1;
      }
    }
    return {
      key,
      label,
      average: count ? Math.round((sum / count) * 10) / 10 : 0,
      count,
    };
  }).filter((c) => c.count > 0);
}

/**
 * Aggregate rating (avg + count) for a tour, from its published reviews.
 *
 * First-party only: federated (Google / TourRadar) reviews still render as cards
 * but are excluded from the "verified reviews" number and from the
 * AggregateRating JSON-LD (Google's structured-data policy forbids third-party
 * reviews in your own markup). For a combined, all-sources display rating (e.g.
 * a teaser link), use `computeReviewAggregate` directly on the full review list.
 */
export const getAggregateForTour = cache(
  async (tourSlug: string): Promise<ReviewAggregate> => {
    const reviews = (await getReviewsForTour(tourSlug)).filter(
      (r) => !isExternalSource(r.source),
    );
    return computeReviewAggregate(reviews);
  },
);

/** Published reviews across a set of tours (e.g. every tour in a destination), newest
 *  first. Fans out to the per-tour cache rather than a Firestore `in` query, so it
 *  isn't bounded by the 10-value `in` limit and reuses `getReviewsForTour`'s cache
 *  when the same tour is also rendered standalone in the same request. */
export async function getReviewsForTours(tourSlugs: string[]): Promise<PublicReview[]> {
  if (tourSlugs.length === 0) return [];
  const perTour = await Promise.all(tourSlugs.map(getReviewsForTour));
  return perTour.flat().sort(byNewest);
}

/** All published reviews across tours (community hub), newest first. */
export const getAllPublishedReviews = cache(
  async (): Promise<PublicReview[]> => {
    const snap = await adminDb
      .collection(REVIEWS_COLLECTION)
      .where("status", "==", "published")
      .limit(HUB_SCAN_LIMIT)
      .get();
    return (await toPublicReviews(snap.docs)).sort(byNewest);
  },
);

/**
 * A handful of published reviews good enough to headline the homepage.
 *
 * Cards are fixed-height and sit three-across, so we want 5-star reviews whose
 * body actually fills a card without overflowing it, spread across different
 * tours rather than three from the same trip. First-party (and verified)
 * reviews rank above federated ones; ties break newest-first.
 *
 * Each filter is a preference, not a hard gate: the selection falls back
 * through progressively looser pools so a young catalog still fills the rail,
 * and returns fewer than `limit` (possibly none) only when the data truly
 * can't cover it. Callers must handle a short/empty result.
 */
export const getFeaturedReviews = cache(
  async (limit = 3): Promise<PublicReview[]> => {
    const all = await getAllPublishedReviews();

    const score = (r: PublicReview) =>
      (isExternalSource(r.source) ? 0 : 2) + (r.verified ? 1 : 0);
    const ranked = [...all].sort((a, b) => score(b) - score(a) || byNewest(a, b));

    // Widest-first pools; each later pool is a superset of the one before it.
    const pools = [
      ranked.filter(
        (r) =>
          r.rating === 5 &&
          r.bodyMarkdown.length >= 80 &&
          r.bodyMarkdown.length <= 500,
      ),
      ranked.filter((r) => r.rating >= 4 && r.bodyMarkdown.length >= 40),
      ranked.filter((r) => r.bodyMarkdown.length > 0),
    ];

    const picked: PublicReview[] = [];
    const pickedIds = new Set<string>();
    // First pass per pool takes one review per tour (variety); a second pass
    // backfills from the same pool if there aren't enough distinct tours.
    for (const pool of pools) {
      for (const oneTourOnly of [true, false]) {
        const seenTours = new Set(picked.map((r) => r.tourSlug));
        for (const r of pool) {
          if (picked.length >= limit) return picked;
          if (pickedIds.has(r.id)) continue;
          if (oneTourOnly && r.tourSlug && seenTours.has(r.tourSlug)) continue;
          picked.push(r);
          pickedIds.add(r.id);
          seenTours.add(r.tourSlug);
        }
      }
    }
    return picked.slice(0, limit);
  },
);

// ─── Writes (submission route) ───────────────────────────────────────────────

export interface CreateReviewInput {
  tourId: string;
  tourSlug: string;
  tourName: string;
  rating: number;
  categoryRatings?: CategoryRatings;
  title?: string;
  bodyMarkdown: string;
  reviewerFirstName: string;
  reviewerLocation?: string;
  reviewerAvatar?: string;
  photos?: string[];
  videos?: ReviewVideo[];
  bookingId: string;
  bookingCode?: string;
}

/**
 * Has this booking already reviewed this tour? (dedup guard) `tourIds` is the
 * tour plus any tours merged into it, so a review left on an old copy counts.
 */
export async function hasReviewForBooking(
  bookingId: string,
  tourIds: string | string[],
): Promise<boolean> {
  if (!bookingId) return false;
  const ids = (Array.isArray(tourIds) ? tourIds : [tourIds]).filter(Boolean);
  if (ids.length === 0) return false;
  const snap = await adminDb
    .collection(REVIEWS_COLLECTION)
    .where("bookingId", "==", bookingId)
    .get();
  return snap.docs.some((d) => ids.includes(String(d.data().tourId ?? "")));
}

/** Create a verified, published user review. Returns the new doc id. */
export async function createReview(input: CreateReviewInput): Promise<string> {
  const now = Timestamp.now();
  const doc: RawDoc = {
    tourId: input.tourId,
    tourSlug: input.tourSlug,
    tourName: input.tourName,
    rating: input.rating,
    bodyMarkdown: input.bodyMarkdown,
    reviewerFirstName: input.reviewerFirstName,
    status: "published",
    source: "user",
    verified: true,
    bookingId: input.bookingId,
    createdAt: now,
    updatedAt: now,
  };
  if (input.categoryRatings && Object.keys(input.categoryRatings).length)
    doc.categoryRatings = input.categoryRatings;
  if (input.title) doc.title = input.title;
  if (input.reviewerLocation) doc.reviewerLocation = input.reviewerLocation;
  if (input.reviewerAvatar) doc.reviewerAvatar = input.reviewerAvatar;
  if (input.photos && input.photos.length) doc.photos = input.photos;
  if (input.videos && input.videos.length) doc.videos = input.videos;
  if (input.bookingCode) doc.bookingCode = input.bookingCode;

  const ref = await adminDb.collection(REVIEWS_COLLECTION).add(doc);
  return ref.id;
}
