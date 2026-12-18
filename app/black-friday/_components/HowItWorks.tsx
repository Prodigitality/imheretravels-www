"use client";

import { motion, useReducedMotion, type Variants } from "framer-motion";
import { formatBalanceDueDate, formatGBP } from "@/lib/sale/ladder";
import type { PublicSlot, SalePaymentTerms } from "@/lib/sale/types";

const EASE = [0.22, 1, 0.36, 1] as const;
/** Bars shown in the ladder example; longer ladders end in a "+N more" cap. */
const EXAMPLE_BARS = 5;
const VIEWPORT = { once: true, amount: 0.3 } as const;

/**
 * Three steps plus the ladder rule, illustrated with a real tour's prices
 * (the first tour in the sale) rather than a made-up example.
 *
 * Motion (once, on scroll into view): the steps rise in one after another
 * with their numbers popping, a line draws between them on desktop, and the
 * ladder bars grow up from the baseline cheapest first. Reduced motion shows
 * everything in place.
 */
export default function HowItWorks({
  holdMinutes,
  percent = null,
  example,
  paymentTerms = null,
}: {
  holdMinutes: number;
  /** Flat-percentage sale: every slot the same % off, so no price ladder to show. */
  percent?: number | null;
  example?: { name: string; originalPrice: number; slots: PublicSlot[] };
  /** Fixed deposit + balance date instead of the reservation fee and instalments. */
  paymentTerms?: SalePaymentTerms | null;
}) {
  const exampleSlot = example?.slots.find((s) => s.state !== "sold") ?? example?.slots[0];
  const reduce = useReducedMotion() ?? false;

  const steps = [
    {
      title: "Pick a tour",
      body: "Choose Solo, Duo or a group. Each person takes one slot: the next free ones, in order.",
    },
    {
      title: `Hold your slots for ${holdMinutes} min`,
      body: "Enter your email and we keep them just for you while you book. Only you see the timer.",
    },
    paymentTerms
      ? {
          title: `Pay a ${formatGBP(paymentTerms.depositGBP)} deposit`,
          body: `Choose your travel date and pay ${formatGBP(paymentTerms.depositGBP)} per person (or the full sale price, if it's less). The rest is due by ${formatBalanceDueDate(paymentTerms.balanceDueDate)}.`,
        }
      : {
          title: "Pay the reservation fee",
          body: "Choose your travel date and pay the reservation fee. The rest is paid in instalments at the sale price.",
        },
  ];

  const list: Variants = { hidden: {}, show: { transition: { staggerChildren: reduce ? 0 : 0.14 } } };
  const step: Variants = reduce
    ? { hidden: { opacity: 1 }, show: { opacity: 1 } }
    : {
        hidden: { opacity: 0, y: 24 },
        show: { opacity: 1, y: 0, transition: { duration: 0.6, ease: EASE } },
      };
  const badge: Variants = reduce
    ? { hidden: { scale: 1 }, show: { scale: 1 } }
    : {
        hidden: { scale: 0.4, opacity: 0 },
        show: { scale: 1, opacity: 1, transition: { type: "spring", stiffness: 420, damping: 18, delay: 0.05 } },
      };
  const bars: Variants = { hidden: {}, show: { transition: { staggerChildren: reduce ? 0 : 0.12, delayChildren: 0.15 } } };
  const bar: Variants = reduce
    ? { hidden: { scaleY: 1 }, show: { scaleY: 1 } }
    : {
        hidden: { scaleY: 0, opacity: 0 },
        show: { scaleY: 1, opacity: 1, transition: { duration: 0.55, ease: EASE } },
      };

  return (
    <section aria-labelledby="how-heading" className="bg-white">
      <div className="mx-auto w-full max-w-7xl px-4 py-12 md:px-8 md:py-16">
        <motion.h2
          id="how-heading"
          className="font-display text-h2-mobile text-midnight md:text-h2-desktop"
          initial={reduce ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={VIEWPORT}
          transition={{ duration: 0.6, ease: EASE }}
        >
          How it works
        </motion.h2>

        <div className="relative mt-8">
          {/* Connector between the step numbers (desktop), drawn left to right. */}
          <motion.span
            aria-hidden="true"
            className="absolute left-[1.375rem] right-[calc((100%-4rem)/3-1.375rem)] top-[1.375rem] hidden h-0.5 origin-left bg-crimson-red/20 md:block"
            initial={reduce ? false : { scaleX: 0 }}
            whileInView={{ scaleX: 1 }}
            viewport={VIEWPORT}
            transition={{ duration: 0.9, ease: EASE, delay: 0.2 }}
          />
          <motion.ol
            className="relative grid gap-6 md:grid-cols-3 md:gap-8"
            variants={list}
            initial="hidden"
            whileInView="show"
            viewport={VIEWPORT}
          >
            {steps.map((s, i) => (
              <motion.li key={s.title} variants={step} className="flex gap-4 md:flex-col md:gap-3">
                <motion.span
                  variants={badge}
                  aria-hidden="true"
                  className="relative flex size-11 shrink-0 items-center justify-center rounded-full bg-crimson-red font-sans text-h6-mobile text-white ring-4 ring-white"
                >
                  {i + 1}
                </motion.span>
                <div>
                  <h3 className="font-sans text-h6-mobile text-midnight md:text-h6-desktop">{s.title}</h3>
                  <p className="mt-1 font-body text-b2-mobile text-dark-gray md:text-b4-desktop">{s.body}</p>
                </div>
              </motion.li>
            ))}
          </motion.ol>
        </div>

        <motion.div
          className="mt-10 rounded-lg bg-light-grey p-5 md:mt-12 md:flex md:items-center md:justify-between md:gap-10 md:p-7"
          initial={reduce ? false : { opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={VIEWPORT}
          transition={{ duration: 0.6, ease: EASE }}
        >
          <div className="md:max-w-sm">
            {percent ? (
              <>
                <p className="font-sans text-h5-mobile text-midnight md:text-h5-desktop">{percent}% off every slot</p>
                <p className="mt-1 font-body text-b2-mobile text-dark-gray md:text-b4-desktop">
                  One slot is one person&apos;s place. Every slot is {percent}% off the price of your travel date, but
                  each tour only has a few, so book before they&apos;re gone.
                </p>
              </>
            ) : (
              <>
                <p className="font-sans text-h5-mobile text-midnight md:text-h5-desktop">Earlier slots = bigger savings</p>
                <p className="mt-1 font-body text-b2-mobile text-dark-gray md:text-b4-desktop">
                  One slot is one person&apos;s place. Slot 1 is the cheapest and each slot after it costs a little more, so
                  the sooner you book, the more you save.
                </p>
              </>
            )}
          </div>
          {percent && example && exampleSlot && (
            <p className="mt-5 font-body text-b2-mobile text-midnight tabular-nums md:mt-0 md:text-b4-desktop">
              {example.name}: <span className="text-dark-gray line-through">{formatGBP(example.originalPrice)}</span>{" "}
              <span className="font-bold">{formatGBP(exampleSlot.salePrice)}</span> per person
            </p>
          )}
          {!percent && example && example.slots.length > 1 && (
            <figure className="mt-5 md:mt-0 md:flex-1">
              <motion.ol
                className="flex items-end gap-1.5 tabular-nums"
                aria-label={`${example.name} slot prices`}
                variants={bars}
                initial="hidden"
                whileInView="show"
                viewport={VIEWPORT}
              >
                {example.slots.slice(0, EXAMPLE_BARS).map((s, i) => (
                  <motion.li
                    key={s.index}
                    variants={bar}
                    className={`flex min-w-0 flex-1 origin-bottom flex-col justify-end rounded-sm px-1.5 pb-2 sm:px-2 ${i === 0 ? "bg-crimson-red text-white" : "bg-white text-midnight"}`}
                    style={{ minHeight: `${56 + i * 14}px` }}
                  >
                    <span className="font-body text-[0.75rem] font-medium">Slot {s.index}</span>
                    <span className="font-body text-[0.8125rem] font-bold sm:text-[0.875rem]">{formatGBP(s.salePrice)}</span>
                  </motion.li>
                ))}
                {example.slots.length > EXAMPLE_BARS && (
                  <motion.li
                    variants={bar}
                    className="flex w-12 shrink-0 origin-bottom flex-col items-center justify-end rounded-sm border-2 border-dashed border-midnight/15 pb-2 text-midnight sm:w-14"
                    style={{ minHeight: `${56 + EXAMPLE_BARS * 14}px` }}
                  >
                    <span className="font-body text-[0.875rem] font-bold">+{example.slots.length - EXAMPLE_BARS}</span>
                    <span className="font-body text-[0.75rem] font-medium">more</span>
                  </motion.li>
                )}
              </motion.ol>
              <figcaption className="mt-2 font-body text-b4-mobile text-dark-gray md:text-b4-desktop">
                {example.name}, usually {formatGBP(example.originalPrice)} per person.{" "}
                <span className="font-medium text-midnight">1 slot = 1 person.</span>
              </figcaption>
            </figure>
          )}
        </motion.div>
      </div>
    </section>
  );
}
