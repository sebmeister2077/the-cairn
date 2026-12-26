import { Link } from "react-router-dom";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { UsageConverterItemRow } from "@/lib/helpers/api";

// Building blocks shared by the market sections of the admin Usage dashboard.

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}

export function ItemLink({ id, name }: { id: number; name: string | null }) {
  return (
    <Link to={`/market/items/${id}`} className="hover:underline">
      {name ?? `#${id}`}
    </Link>
  );
}

export function ItemTable(props: {
  title: string;
  description: string;
  rows: UsageConverterItemRow[];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{props.title}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent>
        {props.rows.length === 0 ? (
          <div className="py-4 text-center text-sm text-muted-foreground">No data in this window.</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Item</th>
                <th className="py-2 pr-4 text-right font-medium tabular-nums">Times</th>
                <th className="py-2 text-right font-medium tabular-nums">Visitors</th>
              </tr>
            </thead>
            <tbody>
              {props.rows.map((r) => (
                <tr key={r.item_id} className="border-b last:border-0">
                  <td className="py-1.5 pr-4">
                    <ItemLink id={r.item_id} name={r.name} />
                  </td>
                  <td className="py-1.5 pr-4 text-right tabular-nums">{r.count.toLocaleString()}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.visitors.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

/** Horizontal share bars for a small categorical breakdown. */
export function ShareBars(props: {
  title: string;
  rows: Array<{ label: string; count: number }>;
  emptyText?: string;
}) {
  const total = props.rows.reduce((s, r) => s + r.count, 0);
  const max = props.rows.reduce((m, r) => Math.max(m, r.count), 0) || 1;
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">{props.title}</div>
      {props.rows.length === 0 ? (
        <div className="text-xs text-muted-foreground">
          {props.emptyText ?? "No data in this window."}
        </div>
      ) : (
        props.rows.map((r) => (
          <div key={r.label} className="space-y-0.5">
            <div className="flex justify-between text-xs">
              <span>{r.label}</span>
              <span className="tabular-nums text-muted-foreground">
                {r.count.toLocaleString()} · {pct(r.count, total)}
              </span>
            </div>
            <div className="h-2 rounded bg-muted">
              <div
                className="h-2 rounded bg-primary"
                style={{ width: `${(r.count / max) * 100}%` }}
              />
            </div>
          </div>
        ))
      )}
    </div>
  );
}
