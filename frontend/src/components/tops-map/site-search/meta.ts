import {
  CloudRain,
  Crosshair,
  Droplets,
  Flag,
  Flame,
  Hourglass,
  Layers,
  LocateFixed,
  MapPin,
  Mountain,
  Route,
  Ruler,
  Ship,
  Store,
  Tent,
  Thermometer,
  Trees,
  Users,
  Waves,
  type LucideIcon,
} from "lucide-react";
import type { SiteConditionKind } from "@/lib/site-search/types";

export const CONDITION_ICONS: Record<SiteConditionKind, LucideIcon> = {
  elevation: Mountain,
  flatness: Ruler,
  coast: Waves,
  temperature: Thermometer,
  rainfall: CloudRain,
  geoactivity: Flame,
  rock: Layers,
  stability: Hourglass,
  ocean: Ship,
  rapids: Droplets,
  claimDistance: Flag,
  claimDensity: Users,
  traders: Store,
  traderClaims: Tent,
  tlTravel: Route,
  spawnDistance: LocateFixed,
  anchors: MapPin,
  forestation: Trees,
  coordinates: Crosshair,
};

export function rockLabel(code: string): string {
  const s = code.replace(/^rock-/, "").replace(/[-_]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatKm2(v: number): string {
  if (v >= 100) return Math.round(v).toLocaleString();
  if (v >= 1) return v.toFixed(1);
  return v.toFixed(2);
}
