"use client";

import { useId, useState, type ReactNode } from "react";

/**
 * The tour page's date list: the first `initial` dates, then a toggle that
 * shows every upcoming date, so visitors can see them all without opening
 * the reservation form.
 */
export default function TourDatesList({ items, initial = 3 }: { items: ReactNode[]; initial?: number }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const hidden = items.length - initial;
  const shown = open || hidden <= 0 ? items : items.slice(0, initial);

  return (
    <>
      <ul id={listId} className="mt-1 space-y-0.5">
        {shown}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={listId}
          className="mt-2 inline-flex items-center gap-1.5 rounded-full font-body text-b4-mobile font-bold text-crimson-red underline-offset-2 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-crimson-red focus-visible:ring-offset-2 md:text-b4-desktop"
        >
          {open ? "Show fewer dates" : `Show all ${items.length} dates`}
          <svg
            viewBox="0 0 16 16"
            className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6l4 4 4-4" />
          </svg>
        </button>
      )}
    </>
  );
}
