import { Button, CopyButton } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  adminCreateProgramDownloadLink,
  programDownloadPageUrl,
  type ProgramDownloadLink,
} from "@/lib/helpers/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Plus } from "lucide-react";
import { useState } from "react";

export function AdminProgramDownloadsGenerateLinkCard() {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [maxActivations, setMaxActivations] = useState(2);
  const [expiresAt, setExpiresAt] = useState("");
  const [notes, setNotes] = useState("");
  const [exeOnly, setExeOnly] = useState(false);
  const [created, setCreated] = useState<ProgramDownloadLink | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      adminCreateProgramDownloadLink({
        label: label.trim() || null,
        max_activations: maxActivations,
        expires_at: expiresAt ? `${expiresAt}T23:59:59Z` : null,
        notes: notes.trim() || null,
        include_keys: !exeOnly,
      }),
    onSuccess: (data) => {
      setCreated(data);
      setLabel("");
      setNotes("");
      setExpiresAt("");
      setExeOnly(false);
      queryClient.invalidateQueries({ queryKey: ["admin-program-links"] });
    },
  });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-4" /> Generate a download link
        </CardTitle>
        <CardDescription>Share the generated link with one recipient.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-start justify-between gap-3 rounded-md border px-3 py-2">
          <div className="space-y-0.5">
            <Label htmlFor="pd-exe-only" className="cursor-pointer">
              Program only (update)
            </Label>
            <p className="text-xs text-muted-foreground">
              Ships just the exe — no license or publish key. For people who already have their
              keys.
            </p>
          </div>
          <Switch id="pd-exe-only" checked={exeOnly} onCheckedChange={setExeOnly} />
        </div>

        <div className="space-y-1">
          <Label htmlFor="pd-label">Label (recipient)</Label>
          <Input
            id="pd-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Alice"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {!exeOnly && (
            <div className="space-y-1">
              <Label htmlFor="pd-max">Max machines</Label>
              <Input
                id="pd-max"
                type="number"
                min={1}
                max={20}
                value={maxActivations}
                onChange={(e) => setMaxActivations(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
          )}
          <div className={`space-y-1 ${exeOnly ? "col-span-2" : ""}`}>
            <Label htmlFor="pd-exp">Expires (optional)</Label>
            <Input
              id="pd-exp"
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="pd-notes">Notes (optional)</Label>
          <Input
            id="pd-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="anything to remember"
          />
        </div>

        {createMut.isError && (
          <p className="text-sm text-destructive">{(createMut.error as Error).message}</p>
        )}

        <Button
          className="w-full"
          onClick={() => createMut.mutate()}
          disabled={createMut.isPending}
        >
          {createMut.isPending ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Plus className="size-4" />
          )}
          Generate link
        </Button>

        {created && (
          <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3">
            <div className="text-sm font-medium">Download link created</div>
            {created.token && (
              <div className="space-y-1.5">
                <code className="block rounded bg-muted px-2 py-1 font-mono text-xs break-all">
                  {programDownloadPageUrl(created.token)}
                </code>
                <CopyButton value={programDownloadPageUrl(created.token)} label="Copy link" />
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Send this link to {created.label || "the recipient"}.{" "}
              {created.include_keys ? (
                <>
                  The zip they download already contains their <code>license.key</code> and{" "}
                  <code>publish.key</code> — you don't need to send anything else.
                </>
              ) : (
                <>
                  The zip contains only the updated program — they keep their existing{" "}
                  <code>license.key</code> and <code>publish.key</code>.
                </>
              )}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
