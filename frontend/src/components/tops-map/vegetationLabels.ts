import { useCallback } from "react";
import { useTranslation } from "@/lib/i18n";

// Codes with a translation under topsMap.vegetationWoods / vegetationSpecies.
// Codes from a newer export fall back to a prettified generator code.
const WOOD_CODES = new Set([
  "ferntree",
  "bamboo",
  "birch",
  "oak",
  "walnut",
  "maple",
  "pine",
  "larch",
  "redwood",
  "cypress",
  "baldcypress",
  "acacia",
  "purpleheart",
  "ebony",
  "kapok",
]);
const SPECIES_CODES = new Set([
  "ferntree-normal-trunk",
  "bamboo-grown-green",
  "bamboo-grown-brown",
  "silverbirch",
  "riverbirch",
  "himalayanbirch",
  "englishoak",
  "walnut",
  "oldenglishoak",
  "crimsonkingmaple",
  "sugarmaple",
  "japanesemaple",
  "norwaymaple",
  "mountainmaple",
  "scotspine",
  "larch",
  "deepforestlarch",
  "bristleconepine",
  "mountainpine",
  "redwoodpine",
  "fir",
  "greenspirecypress",
  "baldcypressswamp",
  "baldcypress",
  "acacia",
  "deadacacia",
  "purpleheart",
  "ebony",
  "deadkapok",
  "kapok",
  "vineykapok",
  "largekapok",
  "largekapok2",
]);

function prettify(code: string): string {
  const s = code.replace(/[-_]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Display names for vegetation wood / species codes from the exporter legend. */
export function useVegetationLabels() {
  const { t } = useTranslation();
  const wood = useCallback(
    (code: string) =>
      WOOD_CODES.has(code) ? t(`topsMap.vegetationWoods.${code}` as "topsMap.vegetationWoods.pine") : prettify(code),
    [t],
  );
  const species = useCallback(
    (code: string) =>
      SPECIES_CODES.has(code)
        ? t(`topsMap.vegetationSpecies.${code}` as "topsMap.vegetationSpecies.fir")
        : prettify(code),
    [t],
  );
  return { wood, species };
}
