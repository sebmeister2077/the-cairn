import { Button, CopyButton } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminCreateLicense } from "@/lib/helpers/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, Plus } from "lucide-react";
import { useState } from "react";

export function AdminLicensesIssueCard() {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [maxActivations, setMaxActivations] = useState(2);
  const [expiresAt, setExpiresAt] = useState("");
  const [notes, setNotes] = useState("");
  const [createdCode, setCreatedCode] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      adminCreateLicense({
        label: label.trim() || null,
        max_activations: maxActivations,
        expires_at: expiresAt ? `${expiresAt}T23:59:59Z` : null,
        notes: notes.trim() || null,
      }),
    onSuccess: (data) => {
      setCreatedCode(data.license_code);
      setLabel("");
      setNotes("");
      setExpiresAt("");
      queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
      queryClient.invalidateQueries({ queryKey: ["admin-license-stats"] });
    },
  });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="size-4" /> Issue a new license
        </CardTitle>
        <CardDescription>Give the generated code to one friend.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="lic-label">Label (friend name)</Label>
          <Input
            id="lic-label"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g. Alice"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="lic-max">Max machines</Label>
            <Input
              id="lic-max"
              type="number"
              min={1}
              max={20}
              value={maxActivations}
              onChange={(e) => setMaxActivations(Math.max(1, Number(e.target.value) || 1))}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lic-exp">Expires (optional)</Label>
            <Input
              id="lic-exp"
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="lic-notes">Notes (optional)</Label>
          <Input
            id="lic-notes"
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
          Create license
        </Button>

        {createdCode && (
          <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3">
            <div className="text-sm font-medium">New license created</div>
            <code className="block rounded bg-muted px-2 py-1 font-mono text-xs break-all">
              {createdCode}
            </code>
            <CopyButton value={createdCode} label="Copy code" />
            <p className="text-xs text-muted-foreground">
              Send this to the friend. They put it in a <code>license.key</code> file next to the
              exe (or pass <code>--license</code>).
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
