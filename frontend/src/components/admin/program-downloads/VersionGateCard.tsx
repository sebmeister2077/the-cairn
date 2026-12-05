import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TextArea } from "@/components/ui/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Package, ShieldAlert } from "lucide-react";
import { useState } from "react";

import { LoadingRow } from "@/components/other/LoadingRow";
import { Badge } from "@/components/ui/badge";
import { CardFooter } from "@/components/ui/card";
import { HelpTip } from "@/components/ui/help-tip";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { adminGetProgramVersionGate, adminSetProgramVersionGate } from "@/lib/helpers/api";
import { Gamepad2, Loader2 } from "lucide-react";

export const OS_PLATFORMS: { id: string; label: string }[] = [
  { id: "win-x64", label: "Windows (x64)" },
  { id: "linux-x64", label: "Linux (x64)" },
];
export function AdminProgramDownloadsVersionGateCard() {
  const queryClient = useQueryClient();
  const gate = useQuery({
    queryKey: ["admin-program-version-gate"],
    queryFn: adminGetProgramVersionGate,
  });

  // Local edit state overlays the loaded values; null means "not yet edited".
  const [minVersion, setMinVersion] = useState<string | null>(null);
  const [blockedMessage, setBlockedMessage] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [clearedVersion, setClearedVersion] = useState<string | null>(null);
  const [unclearedMessage, setUnclearedMessage] = useState<string | null>(null);
  const [checkEnabled, setCheckEnabled] = useState<boolean | null>(null);

  const data = gate.data;
  const minV = minVersion ?? data?.min_supported_version ?? "";
  const blockedM = blockedMessage ?? data?.blocked_message ?? "";
  const updateM = updateMessage ?? data?.update_message ?? "";
  const clearedV = clearedVersion ?? data?.cleared_game_version ?? "";
  const unclearedM = unclearedMessage ?? data?.uncleared_version_message ?? "";
  const checkOn = checkEnabled ?? data?.game_version_check_enabled ?? true;

  const dirty = [
    minVersion,
    blockedMessage,
    updateMessage,
    clearedVersion,
    unclearedMessage,
    checkEnabled,
  ].some((v) => v !== null);

  const saveMut = useMutation({
    mutationFn: () =>
      adminSetProgramVersionGate({
        min_supported_version: minV.trim() || null,
        blocked_message: blockedM.trim() || null,
        update_message: updateM.trim() || null,
        cleared_game_version: clearedV.trim() || null,
        uncleared_version_message: unclearedM.trim() || null,
        game_version_check_enabled: checkOn,
      }),
    onSuccess: (fresh) => {
      queryClient.setQueryData(["admin-program-version-gate"], fresh);
      setMinVersion(null);
      setBlockedMessage(null);
      setUpdateMessage(null);
      setClearedVersion(null);
      setUnclearedMessage(null);
      setCheckEnabled(null);
    },
  });

  const textareaClass = "min-h-[56px]";

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="size-4" /> Version gate
          <HelpTip text="Block outdated clients and message users without touching their licenses. Clients strictly below the minimum version refuse to start; the update prompt and download URL are derived automatically from the latest published build per platform. The cleared game version tells clients which Vintage Story updates have been verified safe." />
        </CardTitle>
        <CardDescription>Control which program and game versions clients may run.</CardDescription>
      </CardHeader>
      <CardContent className="@container">
        {gate.isLoading ? (
          <LoadingRow />
        ) : (
          <div className="grid grid-cols-1 gap-x-6 gap-y-4 @xl:grid-cols-2">
            <section className="space-y-3">
              <h3 className="flex items-center gap-2 text-sm font-medium">
                <Package className="size-3.5" /> Program version
              </h3>
              <div className="space-y-1">
                <Label htmlFor="gate-min">Minimum supported version</Label>
                <Input
                  id="gate-min"
                  value={minV}
                  onChange={(e) => setMinVersion(e.target.value)}
                  placeholder="e.g. 1.2.7 (blank = no block)"
                />
                <p className="text-xs text-muted-foreground">
                  Clients below this version are blocked from running. Leave blank to allow all
                  versions.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="gate-blocked">Blocked message</Label>
                <TextArea
                  id="gate-blocked"
                  className={textareaClass}
                  value={blockedM}
                  onChange={(e) => setBlockedMessage(e.target.value)}
                  placeholder="Shown to blocked users, e.g. “This version is retired, please update.”"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="gate-update">Update prompt message</Label>
                <TextArea
                  id="gate-update"
                  className={textareaClass}
                  value={updateM}
                  onChange={(e) => setUpdateMessage(e.target.value)}
                  placeholder="Optional note shown when an update is offered."
                />
              </div>
              <div className="rounded-md border px-3 py-2 text-xs">
                <div className="mb-1 font-medium text-muted-foreground">
                  Auto update targets (from latest builds)
                </div>
                {OS_PLATFORMS.map((p) => {
                  const l = data?.latest?.[p.id] ?? null;
                  return (
                    <div key={p.id} className="flex items-center justify-between gap-2 py-0.5">
                      <span>{p.label}</span>
                      {l ? (
                        <Badge variant="secondary">{l.version_label || "—"}</Badge>
                      ) : (
                        <span className="text-muted-foreground">none</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <Separator className="@xl:hidden" />

            <section className="space-y-3 @xl:border-l @xl:pl-6">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <h3 className="flex items-center gap-2 text-sm font-medium">
                    <Gamepad2 className="size-3.5" />
                    <Label htmlFor="gate-check-enabled">Game version clearance check</Label>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    When off, clients skip the check entirely: no prompt and no blocked joins. The
                    cleared version below is kept for when you turn it back on.
                  </p>
                </div>
                <Switch
                  id="gate-check-enabled"
                  checked={checkOn}
                  onCheckedChange={setCheckEnabled}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="gate-cleared">Highest cleared game version</Label>
                <Input
                  id="gate-cleared"
                  value={clearedV}
                  onChange={(e) => setClearedVersion(e.target.value)}
                  placeholder="e.g. 1.22.7 (blank = no clearance check)"
                />
                <p className="text-xs text-muted-foreground">
                  The newest Vintage Story version (installed game and TOPS server) verified safe to
                  use VSProxy on. Clients stay silent at or below it; above it they ask the user to
                  continue or abort.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="gate-uncleared">Uncleared version message</Label>
                <TextArea
                  id="gate-uncleared"
                  className="min-h-24"
                  value={unclearedM}
                  onChange={(e) => setUnclearedMessage(e.target.value)}
                  placeholder="Optional note shown with the continue/abort prompt, e.g. “We're still testing 1.23 — wait a day or two.”"
                />
              </div>
            </section>
          </div>
        )}
      </CardContent>
      {!gate.isLoading && (
        <CardFooter className="flex-wrap gap-2">
          <Button onClick={() => saveMut.mutate()} disabled={saveMut.isPending}>
            {saveMut.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            {saveMut.isPending ? "Saving…" : "Save version gate"}
          </Button>
          {dirty && !saveMut.isPending && (
            <span className="text-xs text-amber-600 dark:text-amber-400">Unsaved changes</span>
          )}
          {!dirty && saveMut.isSuccess && !saveMut.isPending && (
            <span className="text-xs text-muted-foreground">Saved.</span>
          )}
          {saveMut.isError && (
            <span className="text-sm text-destructive">{(saveMut.error as Error).message}</span>
          )}
        </CardFooter>
      )}
    </Card>
  );
}
