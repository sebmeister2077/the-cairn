import type { LicenseVersionStatus } from "@/lib/helpers/api";

/**
 * Same rules as the VSProxy client's TryParseVersion (System.Version) and the
 * backend's `_parse_version`: leading "v" and any "-"/"+" suffix are ignored,
 * missing build/revision components compare as -1.
 */
export function parseClientVersion(s: string | null | undefined): number[] | null {
  if (!s || !s.trim()) return null;
  let t = s.trim().replace(/^[vV]+/, "");
  const cut = t.search(/[-+ ]/);
  if (cut >= 0) t = t.slice(0, cut);
  if (!t.includes(".")) t += ".0";
  const parts = t.split(".");
  if (parts.length < 2 || parts.length > 4 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const nums = parts.map(Number);
  while (nums.length < 4) nums.push(-1);
  return nums;
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 4; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export type VersionPolicy = { latest: string | null; min: string | null };

export function pct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

export function classifyVersion(
  version: string | null | undefined,
  policy: VersionPolicy | null | undefined,
): LicenseVersionStatus {
  const v = parseClientVersion(version);
  if (!v) return "unknown";
  const min = parseClientVersion(policy?.min);
  if (min && compare(v, min) < 0) return "blocked";
  const latest = parseClientVersion(policy?.latest);
  if (latest && compare(v, latest) < 0) return "outdated";
  return "latest";
}

export const VERSION_STATUS_ORDER: LicenseVersionStatus[] = [
  "latest",
  "outdated",
  "blocked",
  "unknown",
];

export const VERSION_STATUS_META: Record<
  LicenseVersionStatus,
  { label: string; bar: string; text: string; badge: string }
> = {
  latest: {
    label: "Latest",
    bar: "bg-emerald-500",
    text: "text-emerald-600 dark:text-emerald-400",
    badge: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  },
  outdated: {
    label: "Older",
    bar: "bg-amber-500",
    text: "text-amber-600 dark:text-amber-400",
    badge: "border-amber-500/50 text-amber-700 dark:text-amber-400",
  },
  blocked: {
    label: "Below minimum",
    bar: "bg-destructive",
    text: "text-destructive",
    badge: "border-destructive/50 text-destructive",
  },
  unknown: {
    label: "Unknown",
    bar: "bg-muted-foreground/40",
    text: "text-muted-foreground",
    badge: "border-border text-muted-foreground",
  },
};
