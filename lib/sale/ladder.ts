/**
 * Pure helpers for the slot ladder: formatting, which slots a party would take,
 * and the copy for party sizes. Shared by the server page and client components.
 */

import type {
  PublicSaleAvailability,
  PublicSlot,
  PublicTourAvailability,
  SaleDiscountModel,
  SalePageData,
  SalePaymentTerms,
} from "./types";
import { MAX_PARTY_SIZE } from "./config";

const gbpWhole = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const gbpPence = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** £1,699, or £649.50 when the amount has pence (never "£649.5"). */
export function formatGBP(amount: number): string {
  const pence = Math.round(amount * 100);
  return pence % 100 === 0 ? gbpWhole.format(pence / 100) : gbpPence.format(pence / 100);
}

// UTC, because a date key is the UTC day of the travel date.
const tourDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "Jan 16, 2027" from a date key, as the reservation form shows it. */
export function formatDateKey(key: string): string {
  return tourDate.format(Date.parse(key));
}

const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Jun 20 – Jun 30, 2027" (the year once when both ends share it). */
export function formatDateRange(start: string, end: string | null): string {
  if (!end || end === start) return formatDateKey(start);
  return start.slice(0, 4) === end.slice(0, 4)
    ? `${monthDay.format(Date.parse(start))} – ${formatDateKey(end)}`
    : `${formatDateKey(start)} – ${formatDateKey(end)}`;
}

type SlotDiscount = Pick<PublicSlot, "discountGBP" | "discountPct">;

/**
 * £ off `price` for one slot: its % of that price (to the penny) for a percent
 * slot, else its fixed £. Same rule as the admin's slotDiscountGBP.
 */
export function slotDiscountGBP(price: number, slot: SlotDiscount): number {
  const pct = slot.discountPct;
  return typeof pct === "number" && pct > 0 ? Math.round(price * pct) / 100 : slot.discountGBP;
}

/** A slot's price on a given date: the date's price less the slot's discount (the admin's slotPrice). */
export function datedSalePrice(datePriceGBP: number, slot: SlotDiscount): number {
  return Math.max(0, Math.round((datePriceGBP - slotDiscountGBP(datePriceGBP, slot)) * 100) / 100);
}

/**
 * What one traveller pays today in a sale with fixed payment terms: the
 * deposit, or the whole sale price when that is no more than the deposit.
 * Same rule as the admin's init-payment.
 */
export function saleDepositFor(salePrice: number, terms: SalePaymentTerms): number {
  return Math.min(terms.depositGBP, Math.max(0, salePrice));
}

const civilDay = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** "Fri 22 Jan 2027" from "2027-01-22" (a civil date: no timezone shift). */
export function formatBalanceDueDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  return civilDay.format(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).replace(/,/g, "");
}

/** The sale's flat percentage, or null for a tiered sale. */
export function percentOff(model: SaleDiscountModel | undefined): number | null {
  return model?.type === "percent" && model.percent > 0 ? model.percent : null;
}

/** "20%" or "£250": what one slot saves. */
export function savingLabel(slot: SlotDiscount): string {
  return slot.discountPct ? `${slot.discountPct}%` : formatGBP(slot.discountGBP);
}

/** Solo / Duo / Group of N — one slot per person. */
export function partyLabel(size: number): string {
  if (size <= 1) return "Solo";
  if (size === 2) return "Duo";
  return `Group of ${size}`;
}

export function peopleLabel(n: number): string {
  return n === 1 ? "1 person" : `${n} people`;
}

/** The next `partySize` free slots in ladder order, or null if there aren't enough. */
export function pickSlots(slots: PublicSlot[], partySize: number): PublicSlot[] | null {
  const free = [...slots]
    .sort((a, b) => a.index - b.index)
    .filter((s) => s.state === "available");
  return free.length >= partySize ? free.slice(0, partySize) : null;
}

/** The slots a customer was shown that have gone since, in their current state. */
export function lostSlots(shown: PublicSlot[], current: PublicSlot[]): PublicSlot[] {
  return shown.flatMap((s) => {
    const now = current.find((c) => c.index === s.index);
    if (now?.state === "available") return [];
    return [now ?? { ...s, state: "sold" as const }];
  });
}

/** "Slot 3", "Slots 3 and 4", "Slots 3, 5 and 6", "Slots 3–7". */
export function slotNames(indexes: number[]): string {
  const sorted = [...indexes].sort((a, b) => a - b);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (sorted.length === 1) return `Slot ${first}`;
  if (sorted.length > 2 && last! - first! === sorted.length - 1) return `Slots ${first}–${last}`;
  return `Slots ${sorted.slice(0, -1).join(", ")} and ${last}`;
}

/** Applies the live slot states from a refused claim to one tour. */
export function withSlotStates(
  av: PublicSaleAvailability,
  tourPackageId: string,
  states: Pick<PublicSlot, "index" | "state">[],
): PublicSaleAvailability {
  return {
    ...av,
    tours: av.tours.map((t) => {
      if (t.tourPackageId !== tourPackageId) return t;
      const slots = t.slots.map((s) => ({
        ...s,
        state: states.find((x) => x.index === s.index)?.state ?? s.state,
      }));
      const free = slots.filter((s) => s.state === "available");
      return {
        ...t,
        slots,
        left: free.length,
        onHold: slots.filter((s) => s.state === "on_hold").length,
        nextPrice: free[0]?.salePrice ?? null,
      };
    }),
  };
}

/** Largest party the tour can take right now (0 when nothing is free). */
export function maxParty(av: PublicTourAvailability | undefined): number {
  if (!av) return 0;
  return Math.min(MAX_PARTY_SIZE, av.left);
}

export function isSoldOut(av: PublicTourAvailability | undefined): boolean {
  return !!av && av.slots.length > 0 && av.slots.every((s) => s.state === "sold");
}

/** The hero's offer line: "20% off" for a percent sale, else "Up to £X off". Null without a discount. */
export function heroOfferLabel(data: Pick<SalePageData, "availability" | "discountModel">): string | null {
  const pct = percentOff(data.discountModel);
  if (pct) return data.availability.tours.some((t) => t.slots.length) ? `${pct}% off` : null;
  const max = maxDiscount(data);
  return max > 0 ? `Up to ${formatGBP(max)} off` : null;
}

/** Biggest single-slot saving across the sale — the hero's "Up to £X off". */
export function maxDiscount(data: Pick<SalePageData, "availability">): number {
  let max = 0;
  for (const t of data.availability.tours) {
    for (const s of t.slots) max = Math.max(max, s.discountGBP);
  }
  return max;
}

/**
 * Copy for how many sale places are free (one slot = one person's place),
 * honest and without timers: "Only 10 places at this price" while none have
 * gone, then "Only 7 places left at this price".
 */
export function availabilityLine(av: PublicTourAvailability | undefined): string {
  if (!av || av.slots.length === 0) return "Sale places coming soon";
  const total = av.slots.length;
  if (isSoldOut(av)) return `0 of ${total} sale places left · Sold out`;
  if (av.left === 0) {
    return av.onHold === 1
      ? "Last place on hold — may free up soon"
      : "All places on hold — may free up soon";
  }
  const places = av.left === 1 ? "place" : "places";
  return av.left === total
    ? `Only ${av.left} ${places} at this price`
    : `Only ${av.left} ${places} left at this price`;
}

export function onHoldLine(av: PublicTourAvailability | undefined): string | null {
  if (!av || av.onHold === 0 || av.left === 0) return null;
  return av.onHold === 1
    ? "1 on hold — may free up soon"
    : `${av.onHold} on hold — may free up soon`;
}

/** Splits `${holdId}.${token}` (token may itself contain dots). */
export function splitHoldParam(holdParam: string): { holdId: string; token: string } | null {
  const i = holdParam.indexOf(".");
  if (i <= 0 || i === holdParam.length - 1) return null;
  return { holdId: holdParam.slice(0, i), token: holdParam.slice(i + 1) };
}

/** Reference code shown in manual checkout: first 8 chars of the hold id. */
export function holdReference(holdId: string): string {
  return holdId.slice(0, 8).toUpperCase();
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const londonDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "Europe/London",
});
const londonDateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Europe/London",
});

export type SalePhase = "upcoming" | "live" | "paused" | "ended";

/** Phase from the sale status and window, at `nowMs`. */
export function salePhase(
  sale: Pick<SalePageData, "status" | "startAt" | "endAt">,
  nowMs: number,
): SalePhase {
  if (sale.status === "paused") return "paused";
  if (sale.status === "ended") return "ended";
  if (sale.startAt && nowMs < Date.parse(sale.startAt)) return "upcoming";
  if (sale.endAt && nowMs >= Date.parse(sale.endAt)) return "ended";
  return "live";
}

/** The hero status pill copy. */
export function statusLabel(
  sale: Pick<SalePageData, "status" | "startAt" | "endAt">,
  phase: SalePhase,
): string {
  switch (phase) {
    case "upcoming":
      return `Starts ${londonDateTime.format(new Date(sale.startAt!))}`;
    case "paused":
      return "Sale paused";
    case "ended":
      return "Sale ended";
    default:
      return sale.endAt
        ? `Live now · Ends ${londonDate.format(new Date(sale.endAt))}`
        : "Live now · Ends TBA";
  }
}
