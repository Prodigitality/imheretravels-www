import type { Metadata } from "next";
import { getOpenSaleTourSlugs, getPublicSalePath } from "@/lib/sale-firestore";
import { BLACK_FRIDAY_PROMO_ON } from "@/lib/sale/config";
import "./globals.css";
import Header from "@/app/components/global/Header";
import { signInHref } from "@/lib/portal";
import GoogleTagManager, {
  GoogleTagManagerNoScript,
} from "@/app/components/global/GoogleTagManager";
import ConsentModeDefault from "@/app/components/global/ConsentModeDefault";
import ConsentBanner from "@/app/components/global/ConsentBanner";
import UtmCapture from "@/app/components/global/UtmCapture";
import VisitCounter from "@/app/components/global/VisitCounter";
import { getAllTours, getHostedTours } from "@/lib/tours-firestore";
import { getAllHosts } from "@/lib/resident-hosts-firestore";
import { getAllDestinations } from "@/lib/destinations-firestore";

const BASE_URL = "https://www.imheretravels.com";

// Refresh the Firebase-driven nav at most once per hour (matches tour pages).
export const revalidate = 3600;

export const metadata: Metadata = {
  metadataBase: new URL(BASE_URL),
  alternates: {
    canonical: BASE_URL,
  },
  title: {
    template: "%s — I'm Here Travels",
    default: "I'm Here Travels | Small-Group Tours to the Philippines & Beyond",
  },
  description:
    "I'm Here Travels runs small-group tours across the Philippines, Japan, India, Maldives and more. Journey through stunning destinations, meet like-minded travellers, and make memories that last a lifetime.",
  keywords: [
    "small group tours Philippines",
    "group travel Asia",
    "Philippines tour packages",
    "Japan group tour",
    "Maldives tour",
    "adventure travel",
    "I'm Here Travels",
  ],
  openGraph: {
    type: "website",
    siteName: "I'm Here Travels",
    title: "I'm Here Travels | Small-Group Tours to the Philippines & Beyond",
    description:
      "Small-group adventures across the Philippines, Japan, Maldives, India, Tanzania and beyond. Book your trip and explore the world with us.",
    // og:image comes from app/opengraph-image.jpg (+ twitter-image.jpg): the
    // Siargao jeep with the banner, pre-sized to 1200×630 JPEG (~130KB) so it
    // stays under WhatsApp's ~300KB preview limit and is served from this
    // domain without a redirect. Tour and resident-host pages override it
    // with their own generated cards.
  },
  twitter: {
    card: "summary_large_image",
    title: "I'm Here Travels | Small-Group Tours to the Philippines & Beyond",
    description:
      "Small-group adventures across the Philippines, Japan, Maldives, India, Tanzania and beyond.",
  },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": ["Organization", "TravelAgency"],
      "@id": `${BASE_URL}/#organization`,
      name: "I'm Here Travels",
      url: BASE_URL,
      description:
        "I'm Here Travels runs small-group tours across the Philippines, Japan, India, Maldives and more. We connect people with places and create a positive impact together.",
      logo: {
        "@type": "ImageObject",
        url: `${BASE_URL}/Logos/imheretravels-logo-horizontal-midnight.svg`,
        width: 300,
        height: 80,
      },
      contactPoint: {
        "@type": "ContactPoint",
        contactType: "customer support",
        url: `${BASE_URL}/contact-us`,
        availableLanguage: "English",
      },
      sameAs: [
        "https://www.instagram.com/imheretravels",
        "https://www.facebook.com/imheretravels",
        "https://www.tiktok.com/@imheretravels",
      ],
    },
    {
      "@type": "WebSite",
      "@id": `${BASE_URL}/#website`,
      url: BASE_URL,
      name: "I'm Here Travels",
      description: "Small-group tours across the Philippines, Japan, India, Maldives and beyond.",
      publisher: { "@id": `${BASE_URL}/#organization` },
      potentialAction: [
        {
          "@type": "SearchAction",
          target: {
            "@type": "EntryPoint",
            urlTemplate: `${BASE_URL}/tours?q={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
      ],
    },
    {
      "@type": "SiteLinksSearchBox",
      url: BASE_URL,
      potentialAction: {
        "@type": "SearchAction",
        target: {
          "@type": "EntryPoint",
          urlTemplate: `${BASE_URL}/tours?q={search_term_string}`,
        },
        "query-input": "required name=search_term_string",
      },
    },
    {
      "@type": "ItemList",
      "@id": `${BASE_URL}/#site-navigation`,
      name: "Site Navigation",
      itemListElement: [
        {
          "@type": "SiteLinksSearchBox",
          position: 1,
          name: "Browse All Tours",
          description: "Small-group adventures across Southeast Asia, East Asia, South Asia, Africa, Oceania and South America.",
          url: `${BASE_URL}/tours`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "All Destinations",
          description: "Explore every destination we travel to — Philippines, Japan, Maldives, India and more.",
          url: `${BASE_URL}/all-destinations`,
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "About Us",
          description: "Founded in 2023, we create small-group travel experiences that connect people with places.",
          url: `${BASE_URL}/about-us`,
        },
        {
          "@type": "ListItem",
          position: 4,
          name: "FAQs",
          description: "Answers to common questions about tours, bookings, what's included and travel requirements.",
          url: `${BASE_URL}/faqs`,
        },
        {
          "@type": "ListItem",
          position: 5,
          name: "Contact Us",
          description: "Get in touch with our team for bookings, questions, or custom travel enquiries.",
          url: `${BASE_URL}/contact-us`,
        },
        {
          "@type": "ListItem",
          position: 6,
          name: "Why Choose Us",
          description: "Discover what makes I'm Here Travels different — small groups, curated routes, real experiences.",
          url: `${BASE_URL}/why-us`,
        },
        {
          "@type": "ListItem",
          position: 7,
          name: "Work With Us",
          description: "Become a group tour host, join our affiliate creator programme or partner with us as a travel supplier.",
          url: `${BASE_URL}/work-with-us`,
        },
      ],
    },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [tours, hostedTours, hosts, destinations, salePath, saleSlugs] = await Promise.all([
    getAllTours(),
    getHostedTours(),
    getAllHosts(),
    getAllDestinations(),
    BLACK_FRIDAY_PROMO_ON ? getPublicSalePath() : Promise.resolve(null),
    BLACK_FRIDAY_PROMO_ON ? getOpenSaleTourSlugs() : Promise.resolve([]),
  ]);

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const hostedSlugs = new Set(hostedTours.map((t) => t.slug));

  // Tours dropdown lists only non-hosted active tours; hosted ones live under
  // their own dropdown (both driven by residentHost.attachedTourIds).
  const tourLinks = tours
    .filter((t) => !hostedSlugs.has(t.slug))
    .slice()
    .sort(byName)
    .map((t) => ({ label: t.name, href: `/tours/${t.slug}`, onSale: saleSlugs.includes(t.slug) }));

  const hostedTourLinks = hostedTours
    .slice()
    .sort(byName)
    .map((t) => ({ label: t.name, href: `/tours/${t.slug}`, onSale: saleSlugs.includes(t.slug) }));

  const hostLinks = hosts
    .slice()
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((h) => ({ label: h.pageTitle, href: `/resident-hosts/${h.slug}` }));

  // Destinations dropdown — driven by the active `destinations` collection
  // (already ordered by the CMS `order` field). Mirrors the /all-destinations grid.
  const destinationLinks = destinations.map((d) => ({
    label: d.name,
    href: `/all-destinations/${d.slug}`,
  }));

  return (
    <html lang="en" className="antialiased" data-scroll-behavior="smooth">
      <head>
        {/* Consent Mode defaults — must run before GTM so tags stay dormant until consent. */}
        <ConsentModeDefault />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className="min-h-screen flex flex-col">
        <GoogleTagManagerNoScript />
        <GoogleTagManager />
        <UtmCapture />
        <VisitCounter salePath={salePath} />
        <Header
          tourLinks={tourLinks}
          hostedTourLinks={hostedTourLinks}
          hostLinks={hostLinks}
          destinationLinks={destinationLinks}
          salePath={salePath}
          signInHref={signInHref()}
        />
        {children}
        <ConsentBanner />
      </body>
    </html>
  );
}
