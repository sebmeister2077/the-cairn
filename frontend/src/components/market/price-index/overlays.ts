import type { PriceIndexCategory, PriceIndexCategoryPoint } from "@/models/auction";

/** Distinct from the amber whole-market line. Its length caps how many
 * categories can be compared at once so every line keeps a unique color. */
export const CATEGORY_OVERLAY_COLORS = [
  "#3b82f6",
  "#10b981",
  "#8b5cf6",
  "#f43f5e",
  "#06b6d4",
  "#84cc16",
  "#d946ef",
  "#64748b",
] as const;

export interface CategoryOverlay {
  category: string;
  color: string;
  points: PriceIndexCategoryPoint[];
}

export function categoryHasTrend(c: PriceIndexCategory): boolean {
  return (c.priceTrend?.length ?? 0) >= 2;
}

/** Colors are assigned in selection order; unknown or trend-less categories are skipped. */
export function buildCategoryOverlays(
  categories: PriceIndexCategory[],
  selected: string[],
): CategoryOverlay[] {
  const byName = new Map(categories.map((c) => [c.category, c]));
  const overlays: CategoryOverlay[] = [];
  for (const name of selected) {
    const c = byName.get(name);
    if (!c || !categoryHasTrend(c)) continue;
    if (overlays.length >= CATEGORY_OVERLAY_COLORS.length) break;
    overlays.push({
      category: c.category,
      color: CATEGORY_OVERLAY_COLORS[overlays.length],
      points: c.priceTrend,
    });
  }
  return overlays;
}
