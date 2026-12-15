/**
 * Minimal tour identity lookup for the review flow.
 *
 * The public `Tour` type doesn't carry the Firestore doc id, but reviews need it
 * as the association key (`tourId`). This resolves slug → { id, name, code }
 * straight from `tourPackages`. Server-only.
 */

import { adminDb } from "@/lib/firebase-admin";

export interface TourIdentity {
  id: string;
  slug: string;
  name: string;
  code?: string;
  /** Tours merged into this one in the admin: same trip, older records. */
  aliases: TourAlias[];
}

export interface TourAlias {
  id: string;
  name?: string;
  code?: string;
  slug?: string;
}

/** The `tourPackages` fields the review flow reads. */
type TourPackageDoc = {
  slug?: string;
  name?: string;
  title?: string;
  tourCode?: string;
  code?: string;
  /** Set on a tour merged into another (admin src/lib/tour-merge.ts). */
  mergedInto?: string;
  mergedTours?: { id?: string; name?: string; tourCode?: string; slug?: string }[];
};

function aliasesOf(data: TourPackageDoc): TourAlias[] {
  return (Array.isArray(data.mergedTours) ? data.mergedTours : [])
    .filter((m) => m && typeof m.id === "string" && m.id)
    .map((m) => ({
      id: m.id as string,
      name: m.name || undefined,
      code: m.tourCode || undefined,
      slug: m.slug || undefined,
    }));
}

function toIdentity(id: string, data: TourPackageDoc, fallbackSlug = ""): TourIdentity {
  return {
    id,
    slug: data.slug ?? fallbackSlug,
    name: data.name ?? data.title ?? "",
    code: data.tourCode ?? data.code ?? undefined,
    aliases: aliasesOf(data),
  };
}

/**
 * slug → the tour that owns it. A tour merged into another resolves to the
 * main tour, so an old link still reviews the right trip.
 */
export async function getTourIdentityBySlug(
  slug: string,
): Promise<TourIdentity | null> {
  if (!slug) return null;
  const snap = await adminDb
    .collection("tourPackages")
    .where("slug", "==", slug)
    .limit(5)
    .get();
  if (snap.empty) return null;

  // Prefer a tour that isn't merged away.
  const d = snap.docs.find((x) => !(x.data() as TourPackageDoc).mergedInto) ?? snap.docs[0];
  const data = d.data() as TourPackageDoc;
  if (data.mergedInto) {
    const main = await adminDb.collection("tourPackages").doc(data.mergedInto).get();
    if (main.exists) return toIdentity(main.id, main.data() as TourPackageDoc);
  }
  return toIdentity(d.id, data, slug);
}

/**
 * All reviewable tours as { id, slug, name, code, aliases }. Used to map a
 * traveler's bookings (matched leniently by name/code) to the tours they can
 * review. Only docs that carry a slug are returned (a slug is required to
 * submit). Merged tours are left out: their bookings match the main tour
 * through its aliases.
 */
export async function getAllTourIdentities(): Promise<TourIdentity[]> {
  const snap = await adminDb.collection("tourPackages").get();
  const out: TourIdentity[] = [];
  for (const d of snap.docs) {
    const data = d.data() as TourPackageDoc;
    if (!data.slug || data.mergedInto) continue;
    out.push(toIdentity(d.id, data));
  }
  return out;
}

/** Every tour id a review/booking for `tour` may carry (itself + merged). */
export function tourIdsOf(tour: TourIdentity): string[] {
  return [tour.id, ...tour.aliases.map((a) => a.id)];
}
