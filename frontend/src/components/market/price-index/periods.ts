interface PeriodPoint {
  startUtc: string;
  endUtc?: string;
  partial?: boolean;
}

export interface PeriodRow {
  /** X-axis label. */
  date: string;
  /** Tooltip heading: the period's full date range. */
  period: string;
  partial: boolean;
  [key: string]: unknown;
}

export const PARTIAL_SUFFIX = "Partial";

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Points are labelled by when their period ends, so the newest one reads as the
 * latest data rather than up to two weeks earlier. Older snapshots without
 * `endUtc` fall back to the start date. */
export function periodRow(p: PeriodPoint): PeriodRow {
  const partial = Boolean(p.partial);
  return {
    date: shortDate(p.endUtc ?? p.startUtc),
    period: p.endUtc
      ? `${shortDate(p.startUtc)} – ${shortDate(p.endUtc)}${partial ? " (so far)" : ""}`
      : `From ${shortDate(p.startUtc)}`,
    partial,
  };
}

/** Moves each `key` of a trailing partial row onto a `${key}Partial` series that
 * also holds the previous point, so the still-filling period is drawn as a
 * separate dashed segment. Mutates `rows`. */
export function splitPartialPoint(rows: PeriodRow[], keys: string[]): void {
  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  if (!last?.partial || !prev) return;
  for (const k of keys) {
    prev[k + PARTIAL_SUFFIX] = prev[k];
    last[k + PARTIAL_SUFFIX] = last[k];
    last[k] = undefined;
  }
}

/** Dot style for a partial segment: hollow, so the "so far" point stands out.
 * Draw partial lines before solid ones so the shared point keeps its solid dot. */
export const PARTIAL_DOT = { r: 3, fill: "var(--background)", strokeWidth: 2 };
