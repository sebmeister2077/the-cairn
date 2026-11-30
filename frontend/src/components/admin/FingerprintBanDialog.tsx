import {
  type AdminUserListItem,
  type FingerprintBanReason,
  adminBanFingerprint,
  adminFingerprintBanPreview,
} from "@/lib/helpers/api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const REASONS: { value: FingerprintBanReason; label: string }[] = [
  { value: "ban_evasion", label: "Ban evasion" },
  { value: "duplicate_account", label: "Duplicate accounts" },
  { value: "spam", label: "Spam" },
  { value: "abuse", label: "Abuse" },
  { value: "other", label: "Other" },
];

/**
 * Manual browser-fingerprint ban. Blocks new invite-key claims from the
 * user's fingerprints and optionally revokes every key sharing them.
 */
export function FingerprintBanDialog({
  target,
  onClose,
  onDone,
}: {
  target: AdminUserListItem | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reasonCode, setReasonCode] = useState<FingerprintBanReason>("ban_evasion");
  const [note, setNote] = useState("");
  const [days, setDays] = useState(365);
  const [revokeLinked, setRevokeLinked] = useState(true);

  const preview = useQuery({
    queryKey: ["fingerprint-ban-preview", target?.api_key],
    queryFn: () => adminFingerprintBanPreview(target!.api_key),
    enabled: !!target,
  });

  const banMut = useMutation({
    mutationFn: () =>
      adminBanFingerprint(target!.api_key, {
        reason_code: reasonCode,
        note: note || undefined,
        duration_days: days,
        revoke_linked_keys: revokeLinked,
      }),
    onSuccess: () => {
      onDone();
      onClose();
      setNote("");
    },
  });

  if (!target) return null;
  const fpCount = preview.data?.fingerprints.length ?? 0;
  return (
    <Dialog open={!!target} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Ban browser fingerprint of {target.display_name}</DialogTitle>
          <DialogDescription>
            Blocks new API keys from being claimed in this browser, even after the user clears
            storage or changes IP. Fingerprints can collide between identical devices — review the
            linked keys below first.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="flex flex-col gap-2">
            <Label>Reason</Label>
            <Select value={reasonCode} onValueChange={(v) => setReasonCode(v as FingerprintBanReason)}>
              <SelectTrigger>
                <SelectValue>
                  {(value) => REASONS.find((r) => r.value === value)?.label || "Select a reason"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {REASONS.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Note (optional)</Label>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className="flex flex-col gap-2">
            <Label>Duration (days)</Label>
            <Input
              type="number"
              min={1}
              value={days}
              onChange={(e) => setDays(parseInt(e.target.value || "0", 10))}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={revokeLinked}
              onChange={(e) => setRevokeLinked(e.target.checked)}
            />
            Also revoke this key and every key with the same fingerprint
          </label>
          <div className="flex flex-col gap-1">
            <Label>Blast radius</Label>
            {preview.isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}
            {preview.data && fpCount === 0 && (
              <p className="text-xs text-muted-foreground">
                No fingerprints recorded for this key — nothing to ban.
              </p>
            )}
            {preview.data && fpCount > 0 && (
              <p className="text-xs text-muted-foreground">
                {fpCount} fingerprint(s): {preview.data.fingerprints.map((f) => f.fp).join(", ")}
                {revokeLinked && (
                  <span className="block mt-1">
                    {preview.data.affected_keys.length} other key(s) will be revoked
                    {preview.data.affected_keys.length > 0 && ": "}
                    <span className="font-mono">
                      {preview.data.affected_keys
                        .map((k) => k.display_name ?? k.name ?? k.api_key_id.slice(0, 8))
                        .join(", ")}
                    </span>
                  </span>
                )}
              </p>
            )}
          </div>
          {banMut.error && (
            <p className="text-sm text-destructive">{(banMut.error as Error).message}</p>
          )}
          <div className="flex gap-2 justify-end pt-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={fpCount === 0 || days < 1 || banMut.isPending}
              onClick={() => banMut.mutate()}
            >
              {banMut.isPending ? "Banning…" : "Ban fingerprint"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
