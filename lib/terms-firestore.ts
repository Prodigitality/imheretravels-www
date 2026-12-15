/**
 * Terms & Conditions content for /terms-and-conditions.
 *
 * Published from Admin → Content → Terms & Conditions into Firestore
 * `siteContent/termsAndConditions` (shape: admin/client/src/lib/site-content/
 * terms.ts). Until the first publish, or if Firestore can't be read, the page
 * falls back to the copy in data/termsAndConditions.ts, so it never goes blank.
 */

import { cache } from "react";
import { adminDb } from "@/lib/firebase-admin";
import {
  termsIntro,
  termsLastUpdated,
  termsSections,
} from "@/data/termsAndConditions";

export interface TermsSection {
  heading: string;
  paragraphs: string[];
}

export interface TermsPageContent {
  /** Display date, e.g. "September 23, 2026". */
  lastUpdated: string;
  intro: string[];
  sections: TermsSection[];
}

const FALLBACK: TermsPageContent = {
  lastUpdated: termsLastUpdated,
  intro: termsIntro,
  sections: termsSections,
};

function formatDate(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

export const getTermsContent = cache(async (): Promise<TermsPageContent> => {
  try {
    const snap = await adminDb
      .collection("siteContent")
      .doc("termsAndConditions")
      .get();
    const data = snap.data();
    if (!data) return FALLBACK;

    const sections = Array.isArray(data.sections)
      ? (data.sections as unknown[]).filter(
          (s): s is TermsSection =>
            !!s &&
            typeof (s as TermsSection).heading === "string" &&
            isStringArray((s as TermsSection).paragraphs),
        )
      : [];
    if (sections.length === 0 || typeof data.lastUpdated !== "string") {
      return FALLBACK;
    }

    return {
      lastUpdated: formatDate(data.lastUpdated),
      intro: isStringArray(data.intro) ? data.intro : [],
      sections,
    };
  } catch (error) {
    console.error("[terms] Firestore read failed, using bundled copy:", error);
    return FALLBACK;
  }
});
