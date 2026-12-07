import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";
import { Crosshair } from "lucide-react";

type Props = {
  hoverCoords: { x: number; z: number } | null;
  centerWorldX: number;
  centerWorldZ: number;
};

export function WebmapHoverDisplay({ hoverCoords, centerWorldX, centerWorldZ }: Props) {
  const { t } = useTranslation();
  return (
    <div
      className={cn(
        "absolute bottom-2 right-2 inline-flex items-center w-44 gap-1.5 rounded border transition duration-300 px-2.5 py-1 text-xs font-mono pointer-events-none",
        {
          "border-transparent text-white bg-black/70": hoverCoords,
          "border-dashed border-sky-300/60 bg-slate-900/60 text-sky-200": !hoverCoords,
        },
      )}
    >
      <Crosshair
        className={cn("h-3 w-3", {
          "w-0": hoverCoords,
          "w-3": !hoverCoords,
        })}
        aria-hidden
      />
      {!hoverCoords && <span className="sr-only">{t("topsMap.mapCenterCoords")}</span>}
      <span className="inline-flex items-center justify-between w-full">
        <span>X: {hoverCoords?.x ?? Math.round(centerWorldX)}</span>
        <span>Z: {hoverCoords?.z ?? Math.round(centerWorldZ)}</span>
      </span>
    </div>
  );
}
