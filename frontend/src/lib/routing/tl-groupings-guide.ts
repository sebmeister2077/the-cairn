import { writeIfConsented } from "@/lib/helpers/consent";

/** Drawer controls a guide step can point at (they get a highlight ring). */
export type TLGroupingsGuideTarget = "viewMode" | "files" | "library" | "newGrouping";

export type TLGroupingsGuideStepKey = "intro" | "create" | "show" | "library" | "files";

export const TL_GROUPINGS_GUIDE_STEPS: ReadonlyArray<{
  key: TLGroupingsGuideStepKey;
  target?: TLGroupingsGuideTarget;
}> = [
  { key: "intro" },
  { key: "create", target: "newGrouping" },
  { key: "show", target: "viewMode" },
  { key: "library", target: "library" },
  { key: "files", target: "files" },
];

const GUIDE_SEEN_LS_PREFIX = "tops-map-tl-groupings-guide-seen";

/** Stable id reported to usage telemetry (`guide.*` events). */
export const TL_GROUPINGS_GUIDE_ID = "tl_groupings";

// FNV-1a, so the per-account key doesn't store a second copy of the API key.
function accountKey(apiKey: string): string {
  if (!apiKey) return "anon";
  let h = 0x811c9dc5;
  for (let i = 0; i < apiKey.length; i++) {
    h ^= apiKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

export function hasSeenTLGroupingsGuide(apiKey: string): boolean {
  try {
    return window.localStorage.getItem(`${GUIDE_SEEN_LS_PREFIX}:${accountKey(apiKey)}`) === "1";
  } catch {
    return false;
  }
}

export function markTLGroupingsGuideSeen(apiKey: string): void {
  writeIfConsented(`${GUIDE_SEEN_LS_PREFIX}:${accountKey(apiKey)}`, "1");
}

export function guideTargetForStep(step: number | null): TLGroupingsGuideTarget | undefined {
  return step === null ? undefined : TL_GROUPINGS_GUIDE_STEPS[step]?.target;
}

/** Ring applied to the drawer control the current guide step talks about. */
export const GUIDE_HIGHLIGHT_CLASS =
  "ring-2 ring-amber-400 ring-offset-2 ring-offset-popover rounded-md transition-shadow";
