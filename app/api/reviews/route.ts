import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getTourIdentityBySlug, tourIdsOf } from "@/lib/tour-identity";
import { verifyBookingForTour } from "@/lib/booking-verify";
import {
  createReview,
  hasReviewForBooking,
} from "@/lib/reviews-firestore";
import { MAX_PHOTOS_PER_REVIEW } from "@/lib/review-upload";
import { REVIEW_CATEGORIES } from "@/types/review";
import type { CategoryRatings, ReviewVideo } from "@/types/review";

export const runtime = "nodejs";

const MAX_BODY_CHARS = 5000;
const MAX_TITLE_CHARS = 120;
const MAX_NAME_CHARS = 60;
const MAX_LOCATION_CHARS = 80;

// Only accept image URLs we minted ourselves (from /api/reviews/upload).
const ALLOWED_IMAGE_HOST = "firebasestorage.googleapis.com";

type Body = {
  identifier?: string;
  tourSlug?: string;
  rating?: number;
  categoryRatings?: Record<string, unknown>;
  title?: string;
  bodyMarkdown?: string;
  reviewerFirstName?: string;
  reviewerLocation?: string;
  reviewerAvatar?: string;
  photos?: string[];
  video?: string;
  website?: string; // honeypot — real users leave this empty
};

/** Keep only known category keys with an integer 1–5; undefined if none valid. */
function sanitizeCategoryRatings(raw: unknown): CategoryRatings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: CategoryRatings = {};
  for (const { key } of REVIEW_CATEGORIES) {
    const n = Number((raw as Record<string, unknown>)[key]);
    if (Number.isFinite(n) && n >= 1 && n <= 5) out[key] = Math.round(n);
  }
  return Object.keys(out).length ? out : undefined;
}

function isOwnImageUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url) return false;
  try {
    return new URL(url).hostname === ALLOWED_IMAGE_HOST;
  } catch {
    return false;
  }
}

export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }

  // Honeypot: silently accept bots without writing anything.
  if (body.website && body.website.trim() !== "") {
    return NextResponse.json({ ok: true });
  }

  const identifier = body.identifier?.trim() ?? "";
  const tourSlug = body.tourSlug?.trim() ?? "";
  const rating = Number(body.rating);
  const bodyMarkdown = (body.bodyMarkdown ?? "").trim();
  const reviewerFirstName = (body.reviewerFirstName ?? "").trim().slice(0, MAX_NAME_CHARS);

  if (!identifier || !tourSlug) {
    return NextResponse.json(
      { ok: false, error: "Please verify your booking first." },
      { status: 400 },
    );
  }
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ ok: false, error: "Please choose a star rating." }, { status: 400 });
  }
  if (bodyMarkdown.length < 4) {
    return NextResponse.json({ ok: false, error: "Please write a short review." }, { status: 400 });
  }
  if (bodyMarkdown.length > MAX_BODY_CHARS) {
    return NextResponse.json({ ok: false, error: "Your review is too long." }, { status: 400 });
  }
  if (!reviewerFirstName) {
    return NextResponse.json({ ok: false, error: "Please enter your first name." }, { status: 400 });
  }

  const tour = await getTourIdentityBySlug(tourSlug);
  if (!tour) {
    return NextResponse.json({ ok: false, error: "Unknown tour." }, { status: 404 });
  }

  // Re-verify the booking server-side — never trust the client's earlier check.
  const verification = await verifyBookingForTour({
    identifier,
    tour: { id: tour.id, name: tour.name, code: tour.code, aliases: tour.aliases },
  });
  if (!verification.ok) {
    const error =
      verification.reason === "not_started"
        ? "You can leave a review once your trip has started. Come back when you're travelling with us."
        : "We couldn't verify your booking for this tour.";
    return NextResponse.json({ ok: false, error }, { status: 403 });
  }

  // One review per booking per tour.
  if (await hasReviewForBooking(verification.booking.bookingId, tourIdsOf(tour))) {
    return NextResponse.json(
      { ok: false, error: "You've already reviewed this tour. Thank you!" },
      { status: 409 },
    );
  }

  const photos = Array.isArray(body.photos)
    ? body.photos.filter(isOwnImageUrl).slice(0, MAX_PHOTOS_PER_REVIEW)
    : [];
  const reviewerAvatar = isOwnImageUrl(body.reviewerAvatar) ? body.reviewerAvatar : undefined;
  const videos: ReviewVideo[] = isOwnImageUrl(body.video) ? [{ src: body.video }] : [];

  try {
    const id = await createReview({
      tourId: tour.id,
      tourSlug: tour.slug,
      tourName: tour.name,
      rating: Math.round(rating),
      categoryRatings: sanitizeCategoryRatings(body.categoryRatings),
      title: body.title?.trim().slice(0, MAX_TITLE_CHARS) || undefined,
      bodyMarkdown,
      reviewerFirstName,
      reviewerLocation: body.reviewerLocation?.trim().slice(0, MAX_LOCATION_CHARS) || undefined,
      reviewerAvatar,
      photos,
      videos,
      bookingId: verification.booking.bookingId,
      bookingCode: verification.booking.bookingCode || undefined,
    });

    // Refresh the tour page + community hub so the review appears immediately.
    revalidatePath(`/tours/${tour.slug}`);
    revalidatePath("/reviews");

    return NextResponse.json({ ok: true, id });
  } catch (err) {
    console.error("Review submission failed:", err);
    return NextResponse.json(
      { ok: false, error: "Something went wrong. Please try again." },
      { status: 500 },
    );
  }
}
