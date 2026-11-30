import { type AdminLinkedKey, type AdminUserListItem, adminGetUserFingerprints } from "@/lib/helpers/api";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function fmt(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "—";
}

function KeyRow({ k }: { k: AdminLinkedKey }) {
  return (
    <div className="text-sm border rounded p-2 flex items-center justify-between gap-2">
      <div className="min-w-0">
        <div className="font-mono truncate">{k.display_name ?? k.name ?? "(no account)"}</div>
        <div className="text-xs text-muted-foreground">
          Key created {fmt(k.created_at)} · last seen together {fmt(k.last_seen)}
          {k.shared_fingerprints > 1 && <> · {k.shared_fingerprints} shared fingerprints</>}
        </div>
        {k.api_key && (
          <div className="text-[10px] text-muted-foreground font-mono">
            {k.api_key.slice(0, 8)}…{k.api_key.slice(-4)}
          </div>
        )}
      </div>
      <div className="flex gap-1 shrink-0">
        {k.is_admin && <Badge variant="secondary">Admin</Badge>}
        {k.revoked && <Badge variant="outline">Revoked</Badge>}
        {k.deleted && <Badge variant="outline">Deleted</Badge>}
      </div>
    </div>
  );
}

/** Keys that share this user's browser fingerprint (likely the same person). */
export function LinkedKeysDialog({
  target,
  onClose,
}: {
  target: AdminUserListItem | null;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: ["admin-user-fingerprints", target?.api_key],
    queryFn: () => adminGetUserFingerprints(target!.api_key),
    enabled: !!target,
  });

  if (!target) return null;
  const strong = q.data?.linked_keys.filter((k) => k.match === "fingerprint") ?? [];
  const weak = q.data?.linked_keys.filter((k) => k.match === "hardware_ip") ?? [];
  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Linked keys of {target.display_name}</DialogTitle>
          <DialogDescription>
            API keys seen from the same browser fingerprint. Fingerprints are estimates: identical
            devices can collide, and nothing here is enforced automatically.
          </DialogDescription>
        </DialogHeader>
        {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {q.error && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
        {q.data && (
          <div className="space-y-4 max-h-[60vh] overflow-y-auto">
            <div className="space-y-1">
              <div className="text-xs font-medium">
                Fingerprints ({q.data.fingerprints.length})
              </div>
              {q.data.fingerprints.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  None recorded — the user hasn't accepted analytics consent or hasn't visited
                  since fingerprinting shipped.
                </p>
              )}
              {q.data.fingerprints.map((fp) => (
                <div key={fp.fp_hash} className="text-xs flex items-center gap-2 flex-wrap">
                  <span className="font-mono">{fp.fp}</span>
                  <span className="text-muted-foreground">
                    {fp.key_count} key(s) · {fp.hits} hits · {fmt(fp.first_seen)} – {fmt(fp.last_seen)}
                  </span>
                  {fp.banned && <Badge variant="destructive">Banned</Badge>}
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <div className="text-xs font-medium">Same fingerprint ({strong.length})</div>
              {strong.length === 0 && <p className="text-xs text-muted-foreground">No linked keys.</p>}
              {strong.map((k) => (
                <KeyRow key={k.api_key_id} k={k} />
              ))}
            </div>
            {weak.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium">
                  Same hardware on the same IP ({weak.length}) — weaker evidence
                </div>
                {weak.map((k) => (
                  <KeyRow key={k.api_key_id} k={k} />
                ))}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
