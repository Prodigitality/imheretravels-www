import type { Metadata } from "next";
import Footer from "@/app/components/global/Footer";
import ImageWithSkeleton from "@/app/components/global/ImageWithSkeleton";
import NewsletterForm from "@/app/components/global/NewsletterForm";
import { termsMetadata, termsHero } from "@/data/termsAndConditions";
import { getTermsContent, type TermsPageContent } from "@/lib/terms-firestore";
import { whyUsNewsletter } from "@/data/whyUs";

export const metadata: Metadata = termsMetadata;

// Published from the admin CMS; admin also revalidates this path on publish.
export const revalidate = 3600;

/* ---------- Sections ---------- */

function Hero() {
  return (
    <section className="relative h-72 overflow-hidden md:h-[360px]">
      <ImageWithSkeleton
        src={termsHero.image}
        alt=""
        fill
        priority
        sizes="100vw"
        className="object-cover"
      />
      <div className="absolute inset-0 bg-black/40" />
      <div className="absolute inset-0 flex items-center justify-center px-6 pb-16 text-center md:pb-28">
        <h1 className="font-display text-h1-mobile text-white md:text-h1-desktop">
          {termsHero.title}
        </h1>
      </div>
    </section>
  );
}

function ContentSection({ terms }: { terms: TermsPageContent }) {
  return (
    <div className="relative z-10 mx-auto -mt-20 w-full max-w-5xl px-4 pb-12 md:-mt-28 md:px-8 md:pb-16">
      <div className="rounded-lg bg-white px-6 py-10 shadow-medium md:px-16 md:py-16">
        {/* Last updated */}
        <p className="mb-6 font-body text-b2-mobile text-midnight md:text-b2-desktop">
          Last update: {terms.lastUpdated}
        </p>

        {/* Intro paragraphs */}
        <div className="mb-6 flex flex-col gap-4">
          {terms.intro.map((para, i) => (
            <p
              key={i}
              className="font-body text-b2-mobile text-midnight md:text-b2-desktop"
            >
              {para}
            </p>
          ))}
        </div>

        {/* Numbered sections */}
        {terms.sections.map((section) => (
          <div key={section.heading}>
            <h2 className="mb-4 mt-8 font-sans font-bold text-h5-mobile text-midnight md:text-h5-desktop">
              {section.heading}
            </h2>
            <div className="flex flex-col gap-4">
              {section.paragraphs.map((para, i) => (
                <p
                  key={i}
                  className="font-body text-b2-mobile text-midnight md:text-b2-desktop"
                >
                  {para}
                </p>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function NewsletterSection() {
  return (
    <section className="mx-auto w-full max-w-7xl px-4 pb-16 md:px-8 md:pb-24">
      <div
        className="overflow-hidden rounded-lg bg-white shadow-small"
        style={{ maxWidth: "100%", height: "640px" }}
      >
        <div className="flex h-full flex-col md:flex-row">
          {/* Text + form */}
          <div className="flex flex-col justify-center gap-4 p-8 md:w-1/2 md:shrink-0 md:p-12">
            <h2 className="font-sans text-h3-mobile text-midnight md:text-h3-desktop">
              {whyUsNewsletter.heading}
            </h2>
            <p className="font-body text-b4-mobile text-dark-gray md:text-b4-desktop">
              {whyUsNewsletter.body}
            </p>
            <NewsletterForm buttonClassName="mt-1 inline-flex w-fit items-center justify-center self-start rounded-full bg-crimson-red px-6 py-3 font-body font-medium text-white hover:bg-light-red" />
          </div>
          {/* Image */}
          <div className="relative flex-1">
            <ImageWithSkeleton
              src={whyUsNewsletter.image}
              alt="Travel experience"
              fill
              sizes="(max-width: 768px) 100vw, 50vw"
              className="object-cover"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- Page ---------- */

export default async function TermsAndConditionsPage() {
  const terms = await getTermsContent();
  return (
    <>
      <main className="flex-1 bg-light-grey">
        <Hero />
        <ContentSection terms={terms} />
        <NewsletterSection />
      </main>
      <Footer />
    </>
  );
}
