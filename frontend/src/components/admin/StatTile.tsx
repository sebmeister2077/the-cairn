import { type ReactNode } from "react";

export type StatTileTone = "default" | "warn" | "good";

const TONE_CLASS: Record<StatTileTone, string> = {
  default: "",
  warn: "text-destructive",
  good: "text-emerald-600 dark:text-emerald-400",
};

/** Compact clickable metric used in admin overview strips. */
export function StatTile({
  label,
  value,
  hint,
  tone = "default",
  onClick,
  children,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: StatTileTone;
  onClick?: () => void;
  /** Extra content below the hint, e.g. a mini bar. */
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-w-0 rounded-lg border bg-card px-3 py-2 text-left transition-colors hover:bg-muted/50"
    >
      <div className="truncate text-xs text-muted-foreground">{label}</div>
      <div className={`truncate text-lg font-semibold ${TONE_CLASS[tone]}`}>{value}</div>
      {hint && <div className="truncate text-xs text-muted-foreground">{hint}</div>}
      {children}
    </button>
  );
}
