/**
 * Admin card listing every translocator marked as boat-friendly (sailboat
 * route planner portals), with human-friendly coordinates that link to the
 * TOPS map and an un-mark action.
 *
 * Ids are `"x1,z1,x2,z2"` in map display space (+Z = north, see
 * `tlIdForSegment`), so they're shown as-is. They're cross-referenced with
 * the same TL set the TOPS map draws (`useActiveTranslocators`) to pick up
 * depths and to flag stale ids whose TL no longer exists.
 */

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useBoatFriendlyTLs, useToggleBoatFriendlyTL } from "@/hooks/useBoatFriendlyTLs";
import { useActiveTranslocators } from "@/hooks/useActiveTranslocators";
import { tlIdForSegment } from "@/lib/routing/tl-routing";
import type { WorldLineSegment } from "@/components/tops-map-viewer/MapViewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Loader2, Trash2 } from "lucide-react";

const MAP_LINK_ZOOM = 1;

interface Point {
  x: number;
  z: number;
  y?: number;
}

interface BoatTLRow {
  id: string;
  a: Point;
  b: Point;
  distance: number;
  /** False when the id no longer matches any TL in the current overlay. */
  onMap: boolean;
}

function parseTlId(id: string): [number, number, number, number] | null {
  const parts = id.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  return parts as [number, number, number, number];
}

function fmtPoint(p: Point): string {
  const n = (v: number) => Math.round(v).toLocaleString();
  return p.y != null ? `(${n(p.x)}, ${n(p.y)}, ${n(p.z)})` : `(${n(p.x)}, ${n(p.z)})`;
}

function mapHref(p: Point): string {
  const params = new URLSearchParams({
    x: String(Math.round(p.x)),
    z: String(Math.round(p.z)),
    zoom: String(MAP_LINK_ZOOM),
  });
  return `/multiplayer/tops-map?${params.toString()}`;
}

export function BoatFriendlyTLsCard() {
  const { data: ids, isLoading, error } = useBoatFriendlyTLs();
  // Same TL set the TOPS map draws (and boat ids were created from).
  const { segments } = useActiveTranslocators();
  const toggleMut = useToggleBoatFriendlyTL();
  const [removeTarget, setRemoveTarget] = useState<BoatTLRow | null>(null);

  const rows = useMemo<BoatTLRow[]>(() => {
    if (!ids) return [];
    const byId = new Map<string, WorldLineSegment>();
    for (const seg of segments ?? []) byId.set(tlIdForSegment(seg), seg);

    const out: BoatTLRow[] = [];
    for (const id of ids) {
      const parsed = parseTlId(id);
      if (!parsed) continue;
      const [x1, z1, x2, z2] = parsed;
      const seg = byId.get(id);
      // The overlay segment may be stored in the opposite orientation.
      const sameOrder = !seg || (seg.x1 === x1 && seg.z1 === z1);
      out.push({
        id,
        a: { x: x1, z: z1, y: seg ? (sameOrder ? seg.y1 : seg.y2) : undefined },
        b: { x: x2, z: z2, y: seg ? (sameOrder ? seg.y2 : seg.y1) : undefined },
        distance: Math.hypot(x2 - x1, z2 - z1),
        onMap: segments ? seg !== undefined : true,
      });
    }
    out.sort((p, q) => p.a.x - q.a.x || p.a.z - q.a.z);
    return out;
  }, [ids, segments]);

  const missingCount = segments ? rows.filter((r) => !r.onMap).length : 0;

  return (
    <Card>
      <CardHeader className="gap-2 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="flex items-center gap-2 text-base">
          Boat-friendly translocators
          {ids && <Badge variant="secondary">{rows.length}</Badge>}
          {missingCount > 0 && (
            <Badge variant="destructive" title="Marked ids that match no current translocator">
              {missingCount} not on map
            </Badge>
          )}
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Portals for the sailboat route planner. Click a coordinate to open it on the TOPS map.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading && (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        )}
        {error && <p className="text-sm text-destructive">{(error as Error).message}</p>}
        {toggleMut.error && (
          <p className="text-xs text-destructive">{(toggleMut.error as Error).message}</p>
        )}
        {ids && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No translocators are marked as boat-friendly.
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="text-muted-foreground">
                <tr className="border-b text-left">
                  <th className="px-2 py-1.5 font-medium">#</th>
                  <th className="px-2 py-1.5 font-medium" title="X, Y (depth, when known), Z">
                    Endpoint A
                  </th>
                  <th className="px-2 py-1.5 font-medium" title="X, Y (depth, when known), Z">
                    Endpoint B
                  </th>
                  <th className="px-2 py-1.5 font-medium">Distance</th>
                  <th className="px-2 py-1.5 font-medium">Status</th>
                  <th className="px-2 py-1.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => {
                  const removing = toggleMut.isPending && toggleMut.variables?.tlId === row.id;
                  return (
                    <tr key={row.id} className="border-b last:border-b-0 hover:bg-muted/40">
                      <td className="px-2 py-1.5 text-muted-foreground">{i + 1}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono">
                        <Link className="hover:underline" to={mapHref(row.a)} title="Show on map">
                          {fmtPoint(row.a)}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono">
                        <Link className="hover:underline" to={mapHref(row.b)} title="Show on map">
                          {fmtPoint(row.b)}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5">
                        {Math.round(row.distance).toLocaleString()} blocks
                      </td>
                      <td className="px-2 py-1.5">
                        {row.onMap ? (
                          <Badge variant="secondary">on map</Badge>
                        ) : (
                          <Badge variant="outline" title="No current translocator matches this id">
                            missing
                          </Badge>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        <div className="flex justify-end">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setRemoveTarget(row)}
                            disabled={removing}
                            title="Unmark as boat-friendly"
                          >
                            {removing ? (
                              <Loader2 className="size-4 animate-spin" />
                            ) : (
                              <Trash2 className="size-4" />
                            )}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <ConfirmDialog
          title="Unmark boat-friendly translocator"
          description={
            removeTarget
              ? `Remove ${fmtPoint(removeTarget.a)} \u2192 ${fmtPoint(removeTarget.b)} from the boat-friendly list? The sailboat planner will stop using it.`
              : ""
          }
          open={removeTarget !== null}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => {
            if (removeTarget) {
              toggleMut.mutate({ tlId: removeTarget.id, enabled: false });
              setRemoveTarget(null);
            }
          }}
          confirmLabel="Unmark"
          variant="destructive"
        />
      </CardContent>
    </Card>
  );
}
