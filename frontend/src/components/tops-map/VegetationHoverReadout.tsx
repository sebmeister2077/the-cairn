import { useTranslation } from "@/lib/i18n";
import { getVegetationLegend } from "@/lib/vegetation/loader";
import type { VegetationSample } from "@/lib/vegetation/types";
import { useVegetationLabels } from "./vegetationLabels";

interface VegetationHoverReadoutProps {
  /** The cursor's centered (TOPS) world coords, or null if outside the map. */
  hoverCoords: { x: number; z: number } | null;
  /** `vegetationOverlay.sampleAt(x, z)` for the current cursor. */
  sample: VegetationSample | null;
  /** Floating bottom-left panel (fullscreen) instead of the inline card. */
  floating?: boolean;
}

/** Predicted forest under the cursor while the vegetation overlay is on. */
export function VegetationHoverReadout({ hoverCoords, sample, floating = false }: VegetationHoverReadoutProps) {
  const { t } = useTranslation();
  const labels = useVegetationLabels();
  const containerClass = floating
    ? "pointer-events-none absolute left-3 sm:left-6 bottom-6 sm:bottom-26 z-20 w-72 max-w-[calc(100vw-3rem)] rounded-md border bg-background/95 px-3 py-2 text-xs shadow-md backdrop-blur tabular-nums"
    : "rounded-md border px-3 py-2 text-xs tabular-nums";

  return (
    <div className={containerClass}>
      <div className="flex items-center justify-between gap-3 text-[10px] uppercase tracking-wide text-muted-foreground">
        <span>{t("topsMap.vegetationHoverTitle")}</span>
        <span>{hoverCoords ? `${hoverCoords.x}, ${hoverCoords.z}` : "—, —"}</span>
      </div>
      {hoverCoords && sample ? (
        <>
          <div className="mt-1 font-medium">
            {sample.treesPerChunk > 0
              ? t("topsMap.vegetationHoverTrees", {
                  trees: sample.treesPerChunk.toFixed(1),
                  pct: Math.round(sample.forestationPct),
                })
              : t("topsMap.vegetationHoverNone")}
          </div>
          {sample.wood && (
            <div className="flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: sample.wood.color }}
              />
              {t("topsMap.vegetationHoverWood", { wood: labels.wood(sample.wood.code) })}
            </div>
          )}
          {sample.species && sample.speciesShare != null && (
            <div>
              {t("topsMap.vegetationHoverSpecies", {
                species: labels.species(sample.species.code),
                share: Math.round(sample.speciesShare * 100),
              })}
            </div>
          )}
          {sample.treesPerChunk > 0 && (
            <div>
              {t("topsMap.vegetationHoverCover", {
                cover: Math.round(sample.forestCover * 100),
                min: getVegetationLegend().forestTreesPerChunk,
              })}
            </div>
          )}
          <div className="text-[10px] text-muted-foreground">
            {t("topsMap.vegetationHoverResolution", { blocks: sample.resolutionBlocks })}
          </div>
        </>
      ) : (
        <div className="mt-1 text-muted-foreground">{t("topsMap.vegetationHoverNoData")}</div>
      )}
    </div>
  );
}
