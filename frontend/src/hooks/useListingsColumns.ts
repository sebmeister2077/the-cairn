// Persisted opt-in columns for the Auction Listings table (same pattern as
// `useInsightsColumns`, but inverted: these extras are hidden by default, so
// we store the set of *shown* optional column keys).

import { useSyncExternalStore } from "react";
import { writeIfConsented } from "@/lib/helpers/consent";

// v2: added "notes" (default off) and made "coords" default on.
const STORAGE_KEY = "market.listingsExtraCols.v2";
const DEFAULT_SHOWN: ListingsExtraColumn[] = ["coords"];

export type ListingsExtraColumn = "coords" | "distance" | "deliveryHome" | "travel" | "notes";

export const OPTIONAL_LISTINGS_COLUMNS: { key: ListingsExtraColumn; label: string }[] = [
  { key: "notes", label: "Notes" },
  { key: "coords", label: "Trader coordinates" },
  { key: "distance", label: "Distance from home" },
  { key: "deliveryHome", label: "Delivery cost to home" },
  { key: "travel", label: "Travel time from home" },
];

const VALID = new Set<string>(OPTIONAL_LISTINGS_COLUMNS.map((c) => c.key));

function load(): ListingsExtraColumn[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw == null) return [...DEFAULT_SHOWN];
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) {
      return arr.filter((x): x is ListingsExtraColumn => typeof x === "string" && VALID.has(x));
    }
  } catch {
    /* localStorage unavailable / malformed */
  }
  return [...DEFAULT_SHOWN];
}

let current: ListingsExtraColumn[] = load();
const listeners = new Set<() => void>();

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function commit(next: ListingsExtraColumn[]): void {
  current = next;
  writeIfConsented(STORAGE_KEY, JSON.stringify(next));
  listeners.forEach((l) => l());
}

export function toggleListingsColumn(key: ListingsExtraColumn): void {
  commit(current.includes(key) ? current.filter((k) => k !== key) : [...current, key]);
}

export function hideAllListingsColumns(): void {
  if (current.length) commit([]);
}

/** The optional columns the user turned on, subscribing to changes. */
export function useListingsShownColumns(): ListingsExtraColumn[] {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}
