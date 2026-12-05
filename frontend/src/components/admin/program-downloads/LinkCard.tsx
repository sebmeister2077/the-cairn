import { InfiniteScrollSentinel } from "@/components/other/InfiniteScrollSentinel";
import { LoadingRow } from "@/components/other/LoadingRow";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants, CopyButton } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Separator } from "@/components/ui/separator";
import { useDateFormat } from "@/hooks/useDateFormat";
import type { Page } from "@/hooks/useSimpleInfiniteQuery";
import { PAGE_SIZE } from "@/lib/constants/pagination";
import {
  adminListLicenseAttempts,
  adminListProgramDownloadRedemptions,
  adminRevokeProgramDownloadLink,
  programDownloadPageUrl,
  type LicenseAttempt,
  type ProgramDownloadLink,
  type ProgramDownloadRedemption,
} from "@/lib/helpers/api";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, ExternalLink, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";

export function AdminProgramDownloadsLinkCard({ link }: { link: ProgramDownloadLink }) {
  const { formatDate } = useDateFormat();

  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [showAttempts, setShowAttempts] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const revokeMut = useMutation({
    mutationFn: () => adminRevokeProgramDownloadLink(link.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-program-links"] }),
  });

  const statusVariant =
    link.status === "active" ? "default" : link.status === "revoked" ? "destructive" : "secondary";

  // Build the shareable link from the current frontend origin so it always
  // points at the SPA /download page, not the backend API host.
  const shareUrl = programDownloadPageUrl(link.token);
  const showAttemptsPanel = showAttempts && !!link.license_code;

  return (
    <Card size="sm" className="@container/link">
      <CardContent className="space-y-2">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex min-w-0 items-center gap-2 flex-wrap">
            <span className="font-medium">{link.label || "(no label)"}</span>
            <Badge variant={statusVariant}>{link.status}</Badge>
            <Badge variant={link.include_keys ? "outline" : "secondary"}>
              {link.include_keys ? "full package" : "program only"}
            </Badge>
            <Badge variant="secondary">{link.redeem_count} downloads</Badge>
            {link.include_keys && (
              <Badge variant="secondary">
                {link.active_activations} / {link.max_activations} machines
              </Badge>
            )}
            {link.over_limit_attempts > 0 && (
              <Badge variant="destructive" className="gap-1">
                <ShieldAlert className="size-3" /> {link.over_limit_attempts} over-limit
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            <Button size="xs" variant="outline" onClick={() => setExpanded((v) => !v)}>
              {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              Details
            </Button>
            {link.over_limit_attempts > 0 && (
              <Button
                size="xs"
                variant={showAttempts ? "secondary" : "outline"}
                onClick={() => setShowAttempts((v) => !v)}
              >
                <ShieldAlert className="size-3" /> Over-limit
              </Button>
            )}
            {link.status !== "revoked" && (
              <Button size="xs" variant="destructive" onClick={() => setConfirmRevoke(true)}>
                Revoke
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-x-4 gap-y-1 flex-wrap">
          {shareUrl && (
            <div className="flex min-w-0 items-center gap-1.5 flex-wrap">
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
                {shareUrl}
              </code>
              <CopyButton value={shareUrl} label="Copy link" />
              <a
                href={shareUrl}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ size: "xs", variant: "outline" })}
              >
                <ExternalLink className="size-3" /> Open
              </a>
            </div>
          )}
          <div className="text-xs text-muted-foreground">
            created {formatDate(link.created_at)} · expires {formatDate(link.expires_at)}
            {link.last_redeem_at ? ` · last download ${formatDate(link.last_redeem_at)}` : ""}
          </div>
        </div>

        {(expanded || showAttemptsPanel) && (
          <>
            <Separator />
            {/* Open panels sit side by side on wide cards, stacked on narrow ones. */}
            <div className="grid grid-cols-1 gap-4 @xl/link:auto-cols-fr @xl/link:grid-flow-col">
              {expanded && (
                <div className="min-w-0 space-y-2">
                  {link.include_keys && link.license_code && link.api_key ? (
                    <div className="space-y-1 text-xs">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-muted-foreground">license</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono break-all">
                          {link.license_code}
                        </code>
                        <CopyButton value={link.license_code} />
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-muted-foreground">publish key</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 font-mono break-all">
                          {link.api_key}
                        </code>
                        <CopyButton value={link.api_key} />
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Program-only link — the zip ships just the exe, no license or publish key.
                    </p>
                  )}
                  <PanelHeading>Downloads</PanelHeading>
                  <RedemptionsPanel linkId={link.id} />
                </div>
              )}
              {showAttemptsPanel && (
                <div className="min-w-0 space-y-2">
                  <PanelHeading>Machines that tried to activate past the limit</PanelHeading>
                  <LinkAttemptsPanel licenseCode={link.license_code!} />
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>

      <ConfirmDialog
        open={confirmRevoke}
        title="Revoke this download link?"
        description={
          <>
            <span className="font-mono">{link.label || link.token}</span> will stop working
            immediately and the recipient can no longer download the build. The already-issued
            license and key stay valid — revoke those separately on the Licenses page if needed.
          </>
        }
        confirmLabel="Revoke"
        variant="destructive"
        loading={revokeMut.isPending}
        onCancel={() => setConfirmRevoke(false)}
        onConfirm={() => revokeMut.mutate(undefined, { onSettled: () => setConfirmRevoke(false) })}
      />
    </Card>
  );
}

function PanelHeading({ children }: { children: ReactNode }) {
  return <div className="text-xs font-medium text-muted-foreground">{children}</div>;
}

function RedemptionsPanel({ linkId }: { linkId: number }) {
  const { formatDate } = useDateFormat();
  const redemptions = useQuery({
    queryKey: ["admin-program-redemptions", linkId],
    queryFn: () => adminListProgramDownloadRedemptions(linkId),
  });

  if (redemptions.isLoading) return <LoadingRow text="Loading downloads…" />;

  const items = redemptions.data?.redemptions ?? [];
  if (items.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">No downloads yet.</p>;
  }

  return (
    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
      {items.map((r: ProgramDownloadRedemption) => (
        <div key={r.id} className="rounded-md border px-3 py-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-muted-foreground">{formatDate(r.redeemed_at)}</span>
            <span className="flex items-center gap-2">
              {r.success ? (
                <Badge variant="secondary">ok</Badge>
              ) : (
                <Badge variant="destructive">{r.failure_reason || "failed"}</Badge>
              )}
              <span className="font-mono text-muted-foreground">{r.ip_hash_short || "—"}</span>
            </span>
          </div>
          <div className="mt-0.5 break-all text-muted-foreground">
            {r.user_agent ? `UA: ${r.user_agent}` : "UA: —"}
          </div>
        </div>
      ))}
    </div>
  );
}

function LinkAttemptsPanel({ licenseCode }: { licenseCode: string }) {
  const { formatDate } = useDateFormat();

  const attempts = useInfiniteQuery<Page<LicenseAttempt>>({
    queryKey: ["admin-license-attempts", licenseCode],
    queryFn: ({ pageParam = 0 }) =>
      adminListLicenseAttempts(licenseCode, { offset: pageParam as number, limit: PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset,
  });

  if (attempts.isLoading) return <LoadingRow text="Loading attempts…" />;

  const items = attempts.data?.pages.flatMap((p) => p.items) ?? [];
  if (items.length === 0) {
    return (
      <p className="py-2 text-sm text-muted-foreground">
        No over-limit activation attempts recorded.
      </p>
    );
  }

  return (
    <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
      {items.map((a: LicenseAttempt) => (
        <div key={a.id} className="rounded-md border px-3 py-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="flex items-center gap-2 flex-wrap">
              <ShieldAlert className="size-3.5 text-destructive" />
              {a.app_version && <Badge variant="secondary">v{a.app_version}</Badge>}
            </span>
            <span className="text-muted-foreground">{formatDate(a.attempted_at)}</span>
          </div>
          <div className="mt-0.5 break-all text-muted-foreground">
            {a.ip_hash_short ? `ip ${a.ip_hash_short}` : "ip —"}
            {a.user_agent ? ` · ${a.user_agent}` : ""}
          </div>
        </div>
      ))}
      <InfiniteScrollSentinel query={attempts} />
    </div>
  );
}
