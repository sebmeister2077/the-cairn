import {
  Flag,
  Gavel,
  Hourglass,
  Mountain,
  Pickaxe,
  Store,
  Thermometer,
  Trees,
  Unlink,
  Waves,
  WavesArrowDown,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/helpers/utils";

const WORLD_DATA_ICONS = {
  auction: Gavel,
  oceans: Waves,
  brokenTLs: Unlink,
  rapids: WavesArrowDown,
  traderClaims: Store,
  playerClaims: Flag,
  rockStrata: Pickaxe,
  climate: Thermometer,
  stability: Hourglass,
  elevation: Mountain,
  vegetation: Trees,
} satisfies Record<string, LucideIcon>;

export type WorldDataLayer = keyof typeof WORLD_DATA_ICONS;

/** Decorative icon shown next to each world-data overlay toggle, shared by
 *  the sidebar and fullscreen layer lists so both stay in sync. */
export function WorldDataIcon({ layer, className }: { layer: WorldDataLayer; className?: string }) {
  const Icon = WORLD_DATA_ICONS[layer];
  return <Icon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}
