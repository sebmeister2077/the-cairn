import { PARTIAL_SUFFIX, type PeriodRow } from "@/components/market/price-index/periods";

export interface TooltipLine {
  key: string;
  name: string;
  color: string;
  format?: (value: number, row: PeriodRow) => string;
}

export function PeriodTooltip({
  active,
  payload,
  lines,
  footer,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: unknown }>;
  lines: TooltipLine[];
  footer?: (row: PeriodRow) => string | null;
}) {
  const row = payload?.[0]?.payload as PeriodRow | undefined;
  if (!active || !row) return null;
  const note = footer?.(row);
  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-sm">
      <div className="mb-1 font-medium">{row.period}</div>
      {lines.map((l) => {
        const v = (row[l.key] ?? row[l.key + PARTIAL_SUFFIX]) as number | undefined;
        if (v == null) return null;
        return (
          <div key={l.key} className="flex items-center gap-1.5 tabular-nums">
            <span
              className="inline-block size-2 shrink-0 rounded-full"
              style={{ backgroundColor: l.color }}
              aria-hidden="true"
            />
            <span className="capitalize">{l.name}</span>
            <span className="ml-auto pl-3">{l.format ? l.format(v, row) : v.toFixed(1)}</span>
          </div>
        );
      })}
      {note && <div className="mt-1 text-muted-foreground">{note}</div>}
      {row.partial && (
        <div className="mt-1 max-w-56 text-muted-foreground">
          This period isn't over yet, so this is an early reading that may still change.
        </div>
      )}
    </div>
  );
}
