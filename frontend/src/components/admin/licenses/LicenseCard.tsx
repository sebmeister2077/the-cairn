import { InfiniteScrollSentinel } from "@/components/other/InfiniteScrollSentinel";
import { LoadingRow } from "@/components/other/LoadingRow";
import { Badge } from "@/components/ui/badge";
import { Button, CopyButton } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Separator } from "@/components/ui/separator";
import { TextArea } from "@/components/ui/textarea";
import { useDateFormat } from "@/hooks/useDateFormat";
import type { Page } from "@/hooks/useSimpleInfiniteQuery";
import { PAGE_SIZE } from "@/lib/constants/pagination";
import {
  adminDismissActivationFlag,
  adminListLicenseActivations,
  adminListLicenseAttempts,
  adminRevokeLicense,
  adminRevokeLicenseActivation,
  adminSetLicenseParameters,
  type License,
  type LicenseActivation,
  type LicenseAttempt,
} from "@/lib/helpers/api";
import {
  classifyVersion,
  VERSION_STATUS_META,
  type VersionPolicy,
} from "@/components/admin/licenses/version";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  MonitorSmartphone,
  Save,
  Settings2,
  ShieldAlert,
  SlidersHorizontal,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";

function invalidateLicenseViews(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ["admin-licenses"] });
  queryClient.invalidateQueries({ queryKey: ["admin-license-stats"] });
}

function isPast(iso: string | null): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

function shortFp(fp: string): string {
  return fp.length > 16 ? `${fp.slice(0, 8)}…${fp.slice(-6)}` : fp;
}

function fmtVal(v: unknown): string {
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

type ParamDiff = {
  added: string[];
  removed: string[];
  changed: { key: string; from: unknown; to: unknown }[];
};

function diffParams(
  prev: Record<string, unknown> | null,
  cur: Record<string, unknown> | null,
): ParamDiff {
  const p = prev ?? {};
  const c = cur ?? {};
  const added: string[] = [];
  const removed: string[] = [];
  const changed: { key: string; from: unknown; to: unknown }[] = [];
  for (const k of Object.keys(c)) {
    if (!(k in p)) added.push(k);
    else if (JSON.stringify(p[k]) !== JSON.stringify(c[k]))
      changed.push({ key: k, from: p[k], to: c[k] });
  }
  for (const k of Object.keys(p)) {
    if (!(k in c)) removed.push(k);
  }
  added.sort();
  removed.sort();
  changed.sort((a, b) => a.key.localeCompare(b.key));
  return { added, removed, changed };
}

export function VersionBadge({
  version,
  policy,
}: {
  version: string | null;
  policy: VersionPolicy | null;
}) {
  const status = classifyVersion(version, policy);
  const meta = VERSION_STATUS_META[status];
  const title =
    status === "blocked"
      ? `Below the minimum supported version (${policy?.min})`
      : status === "outdated"
        ? `Older than the latest build (${policy?.latest})`
        : status === "latest"
          ? "On the latest build"
          : "Version not reported";
  return (
    <Badge variant="outline" className={meta.badge} title={title}>
      {version ? `v${version}` : "v?"}
    </Badge>
  );
}

export function AdminLicensesLicenseCard({
  lic,
  versionPolicy,
}: {
  lic: License;
  versionPolicy: VersionPolicy | null;
}) {
  const queryClient = useQueryClient();
  const { formatDate } = useDateFormat();
  const [showMachines, setShowMachines] = useState(false);
  const [showAttempts, setShowAttempts] = useState(false);
  const [showParams, setShowParams] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const revoked = lic.status !== "active";
  const expired = !revoked && isPast(lic.expires_at);

  const revokeMut = useMutation({
    mutationFn: () => adminRevokeLicense(lic.license_code),
    onSuccess: () => invalidateLicenseViews(queryClient),
  });

  const statusLabel = revoked ? lic.status : expired ? "expired" : "active";
  const statusVariant = revoked ? "destructive" : expired ? "secondary" : "default";
  const anyPanel = showMachines || showParams || showAttempts;

  return (
    <Card size="sm" className="@container/license">
      <CardContent className="space-y-2">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex min-w-0 items-center gap-2 flex-wrap">
            <span className="font-medium">{lic.label || "(no label)"}</span>
            <Badge variant={statusVariant}>{statusLabel}</Badge>
            <Badge variant="secondary">
              {lic.active_activations} / {lic.max_activations} machines
            </Badge>
            {lic.app_versions?.map((v) => (
              <VersionBadge key={v} version={v} policy={versionPolicy} />
            ))}
            {lic.parameter_overrides && (
              <Badge variant="outline" className="gap-1">
                <Settings2 className="size-3" /> overrides
              </Badge>
            )}
            {lic.over_limit_attempts > 0 && (
              <Badge variant="destructive" className="gap-1">
                <ShieldAlert className="size-3" /> {lic.over_limit_attempts} over-limit
              </Badge>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              variant={showMachines ? "secondary" : "outline"}
              onClick={() => setShowMachines((v) => !v)}
            >
              {showMachines ? (
                <ChevronDown className="size-3" />
              ) : (
                <ChevronRight className="size-3" />
              )}
              Machines
            </Button>
            <Button
              size="xs"
              variant={showParams ? "secondary" : "outline"}
              onClick={() => setShowParams((v) => !v)}
            >
              <Settings2 className="size-3" /> Parameters
            </Button>
            {lic.over_limit_attempts > 0 && (
              <Button
                size="xs"
                variant={showAttempts ? "secondary" : "outline"}
                onClick={() => setShowAttempts((v) => !v)}
              >
                <ShieldAlert className="size-3" /> Over-limit
              </Button>
            )}
            {!revoked && (
              <Button size="xs" variant="destructive" onClick={() => setConfirmRevoke(true)}>
                Revoke
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-x-4 gap-y-1 flex-wrap">
          <div className="flex min-w-0 items-center gap-1.5 flex-wrap">
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">
              {lic.license_code}
            </code>
            <CopyButton value={lic.license_code} label="Copy code" />
          </div>
          <div className="text-xs text-muted-foreground">
            created {formatDate(lic.created_at)} · expires {formatDate(lic.expires_at)}
            {lic.last_seen_at ? ` · last seen ${formatDate(lic.last_seen_at)}` : " · never used"}
          </div>
        </div>
        {lic.notes && <div className="text-xs text-muted-foreground">{lic.notes}</div>}

        {anyPanel && (
          <>
            <Separator />
            {/* Open panels sit side by side on wide cards, stacked on narrow ones. */}
            <div className="grid grid-cols-1 gap-4 @2xl/license:auto-cols-fr @2xl/license:grid-flow-col">
              {showMachines && (
                <div className="min-w-0 space-y-2">
                  <PanelHeading>Bound machines</PanelHeading>
                  <ActivationsPanel licenseCode={lic.license_code} versionPolicy={versionPolicy} />
                </div>
              )}
              {showParams && (
                <div className="min-w-0 space-y-2">
                  <PanelHeading>Parameter overrides</PanelHeading>
                  <OverridesPanel lic={lic} />
                </div>
              )}
              {showAttempts && (
                <div className="min-w-0 space-y-2">
                  <PanelHeading>Machines that tried to activate past the limit</PanelHeading>
                  <AttemptsPanel licenseCode={lic.license_code} />
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>

      <ConfirmDialog
        open={confirmRevoke}
        title="Revoke this license?"
        description={
          <>
            <span className="font-mono">{lic.label || lic.license_code}</span> will stop working on
            the next online check (within ~24h of any cached token expiring). This cannot be undone.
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

function ActivationsPanel({
  licenseCode,
  versionPolicy,
}: {
  licenseCode: string;
  versionPolicy: VersionPolicy | null;
}) {
  const queryClient = useQueryClient();
  const activations = useQuery({
    queryKey: ["admin-license-activations", licenseCode],
    queryFn: () => adminListLicenseActivations(licenseCode),
  });

  const unbindMut = useMutation({
    mutationFn: (fingerprint: string) => adminRevokeLicenseActivation(licenseCode, fingerprint),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-license-activations", licenseCode] });
      invalidateLicenseViews(queryClient);
    },
  });

  const dismissMut = useMutation({
    mutationFn: (fingerprint: string) => adminDismissActivationFlag(licenseCode, fingerprint),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-license-activations", licenseCode] });
      queryClient.invalidateQueries({ queryKey: ["admin-license-stats"] });
    },
  });

  if (activations.isLoading) return <LoadingRow text="Loading machines…" />;

  const items = activations.data?.items ?? [];
  if (items.length === 0) {
    return (
      <p className="py-2 text-sm text-muted-foreground">
        No machines have activated this license yet.
      </p>
    );
  }

  return (
    <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
      {items.map((a: LicenseActivation) => (
        <ActivationRow
          key={a.fingerprint}
          a={a}
          versionPolicy={versionPolicy}
          onUnbind={() => unbindMut.mutate(a.fingerprint)}
          unbinding={unbindMut.isPending}
          onDismiss={() => dismissMut.mutate(a.fingerprint)}
          dismissing={dismissMut.isPending}
        />
      ))}
    </div>
  );
}

function ActivationRow({
  a,
  versionPolicy,
  onUnbind,
  unbinding,
  onDismiss,
  dismissing,
}: {
  a: LicenseActivation;
  versionPolicy: VersionPolicy | null;
  onUnbind: () => void;
  unbinding: boolean;
  onDismiss: () => void;
  dismissing: boolean;
}) {
  const { formatDate } = useDateFormat();
  const [showParams, setShowParams] = useState(false);
  const params = a.parameters ?? null;
  const paramKeys = params ? Object.keys(params).sort() : [];
  const diff = a.params_changed ? diffParams(a.parameters_prev, params) : null;

  return (
    <div className="rounded-md border px-3 py-2 text-sm">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <MonitorSmartphone className="size-4 text-muted-foreground" />
            <span className="font-mono text-xs">{shortFp(a.fingerprint)}</span>
            {a.app_version && <VersionBadge version={a.app_version} policy={versionPolicy} />}
            {a.revoked && <Badge variant="destructive">unbound</Badge>}
            {a.params_changed && (
              <Badge variant="destructive" className="gap-1">
                <AlertTriangle className="size-3" /> params changed
              </Badge>
            )}
          </div>
          <div className="text-xs text-muted-foreground">
            first {formatDate(a.first_seen)} · last {formatDate(a.last_seen)}
            {a.params_changed && a.params_changed_at
              ? ` · changed ${formatDate(a.params_changed_at)}`
              : ""}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {params && (
            <Button size="xs" variant="outline" onClick={() => setShowParams((v) => !v)}>
              <SlidersHorizontal className="size-3" /> Params
            </Button>
          )}
          {a.params_changed && (
            <Button size="xs" variant="outline" disabled={dismissing} onClick={onDismiss}>
              <Check className="size-3" /> Dismiss
            </Button>
          )}
          {!a.revoked && (
            <Button size="xs" variant="outline" disabled={unbinding} onClick={onUnbind}>
              <Ban className="size-3" /> Unbind
            </Button>
          )}
        </div>
      </div>

      {diff && (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) && (
        <div className="mt-2 space-y-1 rounded bg-muted/50 px-2 py-1.5 text-xs">
          <div className="font-medium">Changes since previous run</div>
          {diff.added.map((k) => (
            <div key={`a-${k}`} className="font-mono text-green-600 dark:text-green-400">
              + {k} = {fmtVal(params?.[k])}
            </div>
          ))}
          {diff.removed.map((k) => (
            <div key={`r-${k}`} className="font-mono text-red-600 dark:text-red-400">
              − {k} = {fmtVal(a.parameters_prev?.[k])}
            </div>
          ))}
          {diff.changed.map((c) => (
            <div key={`c-${c.key}`} className="font-mono text-amber-600 dark:text-amber-400">
              ~ {c.key}: {fmtVal(c.from)} → {fmtVal(c.to)}
            </div>
          ))}
        </div>
      )}

      {showParams && params && (
        <div className="mt-2 rounded bg-muted/50 px-2 py-1.5 text-xs">
          {paramKeys.length === 0 ? (
            <span className="text-muted-foreground">No parameters reported.</span>
          ) : (
            paramKeys.map((k) => {
              const changedKey = diff?.changed.some((c) => c.key === k) || diff?.added.includes(k);
              return (
                <div key={k} className="font-mono break-all">
                  <span className={changedKey ? "text-amber-600 dark:text-amber-400" : ""}>
                    {k}
                  </span>
                  <span className="text-muted-foreground"> = {fmtVal(params[k])}</span>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function AttemptsPanel({ licenseCode }: { licenseCode: string }) {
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
    <div className="max-h-96 space-y-1.5 overflow-y-auto pr-1">
      {items.map((a: LicenseAttempt) => (
        <div key={a.id} className="rounded-md border px-3 py-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="flex items-center gap-2 flex-wrap">
              <ShieldAlert className="size-3.5 text-destructive" />
              <span className="font-mono">
                {a.fingerprint ? shortFp(a.fingerprint) : "unknown"}
              </span>
              {a.app_version && <Badge variant="secondary">v{a.app_version}</Badge>}
            </span>
            <span className="text-muted-foreground">{formatDate(a.attempted_at)}</span>
          </div>
          <div className="mt-0.5 text-muted-foreground break-all">
            {a.ip_hash_short ? `ip ${a.ip_hash_short}` : "ip —"}
            {a.user_agent ? ` · ${a.user_agent}` : ""}
          </div>
        </div>
      ))}
      <InfiniteScrollSentinel query={attempts} />
    </div>
  );
}

function OverridesPanel({ lic }: { lic: License }) {
  const queryClient = useQueryClient();
  const { formatDate } = useDateFormat();
  const initial = lic.parameter_overrides ? JSON.stringify(lic.parameter_overrides, null, 2) : "";
  const [text, setText] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  const saveMut = useMutation({
    mutationFn: (parameters: Record<string, unknown> | null) =>
      adminSetLicenseParameters(lic.license_code, parameters),
    onSuccess: () => {
      setError(null);
      invalidateLicenseViews(queryClient);
    },
  });

  function parseOverrides(): Record<string, unknown> | null | undefined {
    const trimmed = text.trim();
    if (!trimmed) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid JSON");
      return undefined;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      setError('Overrides must be a JSON object, e.g. { "ThrottleMs": 25 }');
      return undefined;
    }
    setError(null);
    return parsed as Record<string, unknown>;
  }

  function onSave() {
    const parsed = parseOverrides();
    if (parsed === undefined) return; // parse error already surfaced
    saveMut.mutate(parsed);
  }

  function onClear() {
    setText("");
    setError(null);
    saveMut.mutate(null);
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Pushed to every machine on this key and applied the next time the client checks its license
        (within ~24h). A JSON object of ProxyConfig keys, e.g.{" "}
        <code className="font-mono">{`{ "ThrottleMs": 25, "ClayFlowCount": 32 }`}</code>. Unknown
        and licensing-secret keys are ignored by the client.
      </p>
      <TextArea
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
        placeholder={'{\n  "ThrottleMs": 25\n}'}
        rows={6}
        className="font-mono text-xs"
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
      <div className="flex items-center gap-2 flex-wrap">
        <Button size="xs" disabled={saveMut.isPending} onClick={onSave}>
          <Save className="size-3" /> Save overrides
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={saveMut.isPending || (!text.trim() && !lic.parameter_overrides)}
          onClick={onClear}
        >
          <Ban className="size-3" /> Clear
        </Button>
        {saveMut.isPending && <Loader2 className="size-4 animate-spin" />}
        <span className="text-xs text-muted-foreground">
          {lic.overrides_updated_at
            ? `updated ${formatDate(lic.overrides_updated_at)}`
            : "no overrides set"}
        </span>
      </div>
    </div>
  );
}
