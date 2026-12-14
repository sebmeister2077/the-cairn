import { useEffect, useMemo, useRef, useState } from "react";
import { CircleHelp, Database, Download, Globe, Plus, Upload } from "lucide-react";

import type { WorldLineSegment } from "@/components/tops-map-viewer/MapViewer";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/helpers/utils";
import {
  parseImport,
  serializeForExport,
  tlIdFor,
  type TLGrouping,
  type UseTLGroupingsResult,
} from "@/lib/routing/tl-groupings";
import {
  GUIDE_HIGHLIGHT_CLASS,
  guideTargetForStep,
  hasSeenTLGroupingsGuide,
  markTLGroupingsGuideSeen,
  TL_GROUPINGS_GUIDE_ID,
  TL_GROUPINGS_GUIDE_STEPS,
  type TLGroupingsGuideTarget,
} from "@/lib/routing/tl-groupings-guide";
import {
  recordGroupingFileEvent,
  recordGuideClosed,
  recordGuideShown,
} from "@/lib/helpers/feature-analytics";
import { countPendingUpdates, useGroupingSubscriptions } from "@/hooks/useGroupingLibrary";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { consumeDialogStateSnapshot } from "@/store/slices/topsMapPreview";
import { setStoredConsent } from "@/lib/helpers/consent";
import { Trans, useTranslation } from "@/lib/i18n";
import { GroupingLibraryDialog } from "./library/GroupingLibraryDialog";
import { PublishGroupingDialog } from "./library/PublishGroupingDialog";
import { MarkGroupingElkDialog } from "./MarkGroupingElkDialog";
import { TLGroupingListItem } from "./TLGroupingListItem";
import { TLGroupingsGuide } from "./TLGroupingsGuide";
import viewModeAllImg from "@/assets/Guides/TLGroupings/ViewModeAll.webp";
import viewModeFilterImg from "@/assets/Guides/TLGroupings/ViewModeOnlySelected.webp";
import viewModeHighlightImg from "@/assets/Guides/TLGroupings/ViewModeHighlightSelected.webp";

export type TLGroupingsViewMode = "all" | "filter" | "highlight";

const VIEW_MODE_PREVIEWS: Record<TLGroupingsViewMode, string> = {
  all: viewModeAllImg,
  filter: viewModeFilterImg,
  highlight: viewModeHighlightImg,
};

interface TLGroupingsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  store: UseTLGroupingsResult;

  /** All TL segments currently loaded for the page, used for "missing" counts. */
  allSegments: WorldLineSegment[];

  viewMode: TLGroupingsViewMode;
  onViewModeChange: (mode: TLGroupingsViewMode) => void;

  activeGroupingIds: ReadonlySet<string>;
  onToggleActive: (id: string) => void;

  editingGroupingId: string | null;
  onStartEditing: (id: string) => void;
  onStopEditing: () => void;
}

/**
 * Right-side sheet that lists the user's TL groupings and surfaces the
 * controls used by the favorites feature: per-grouping activate / edit /
 * delete / rename, view-mode segmented control, and JSON import/export.
 */
export function TLGroupingsDrawer({
  open,
  onOpenChange,
  store,
  allSegments,
  viewMode,
  onViewModeChange,
  activeGroupingIds,
  onToggleActive,
  editingGroupingId,
  onStartEditing,
  onStopEditing,
}: TLGroupingsDrawerProps) {
  const { t } = useTranslation();
  const { groupings, createGrouping, renameGrouping, deleteGrouping, importJSON, setColor } = store;

  const dispatch = useAppDispatch();
  const isAdmin = useAppSelector((s) => s.auth.isAdmin);
  const apiKey = useAppSelector((s) => s.auth.apiKey);
  const signedIn = Boolean(apiKey);
  // TL groupings persist to localStorage, so the whole feature is gated on
  // the user having accepted browser storage. Other map overlays are not.
  const storageConsented = useAppSelector((s) => s.consent.value === "accepted");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingImport, setPendingImport] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<TLGrouping | null>(null);

  // Community library dialog + per-grouping publish dialog state.
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [publishTarget, setPublishTarget] = useState<TLGrouping | null>(null);
  // Per-grouping bulk-attest-elk dialog state.
  const [markElkTarget, setMarkElkTarget] = useState<TLGrouping | null>(null);

  // The bulk-attest dialog can hand off to a fullscreen "preview mode"
  // that lives in TOPSMapViewPage. While preview is active we want the
  // dialog unmounted (so the map is unobstructed); when preview exits
  // the slice still carries the grouping id we should re-open the
  // dialog for, plus the snapshot the dialog will re-hydrate from. We
  // derive the effective target instead of mirroring it into local
  // state so React doesn't see a setState-in-effect cascade.
  const previewActive = useAppSelector((s) => s.topsMapPreview.active);
  const previewGroupingId = useAppSelector((s) => s.topsMapPreview.groupingId);

  // The drawer (a portalled sheet) sits above the map's floating
  // "Exit preview" button, so keeping it open would cover the only way
  // out of preview. Close it the moment preview activates.
  useEffect(() => {
    if (previewActive && open) onOpenChange(false);
  }, [previewActive, open, onOpenChange]);
  const effectiveMarkElkTarget: TLGrouping | null = useMemo(() => {
    if (previewActive) return null;
    if (previewGroupingId) {
      const found = groupings.find((g) => g.id === previewGroupingId);
      if (found) return found;
    }
    return markElkTarget;
  }, [previewActive, previewGroupingId, markElkTarget, groupings]);

  // Surface a badge on the library button when any subscribed grouping has an
  // upstream update. Only queried while signed in.
  const subscriptions = useGroupingSubscriptions(signedIn && open);
  const updateCount = countPendingUpdates(subscriptions.data);

  // First-open guide, remembered per account. Re-evaluated whenever the drawer
  // opens, storage consent is granted inside it, or the account changes.
  const [guideStep, setGuideStep] = useState<number | null>(null);
  const [guideAutoStarts, setGuideAutoStarts] = useState(0);
  const guideCheckKey = open && storageConsented ? apiKey : null;
  const [prevGuideCheckKey, setPrevGuideCheckKey] = useState<string | null>(null);
  if (guideCheckKey !== prevGuideCheckKey) {
    setPrevGuideCheckKey(guideCheckKey);
    if (guideCheckKey !== null && !hasSeenTLGroupingsGuide(guideCheckKey)) {
      setGuideStep(0);
      setGuideAutoStarts((n) => n + 1);
    }
  }
  // The auto-start is decided during render, so its telemetry fires here.
  useEffect(() => {
    if (guideAutoStarts > 0) recordGuideShown(TL_GROUPINGS_GUIDE_ID, "auto");
  }, [guideAutoStarts]);
  const guideTarget = guideTargetForStep(guideStep);
  const highlightIf = (target: TLGroupingsGuideTarget) =>
    guideTarget === target ? GUIDE_HIGHLIGHT_CLASS : undefined;

  function openGuide() {
    setGuideStep(0);
    recordGuideShown(TL_GROUPINGS_GUIDE_ID, "manual");
  }

  function closeGuide(reason: "skipped" | "completed") {
    if (guideStep !== null) {
      recordGuideClosed(
        TL_GROUPINGS_GUIDE_ID,
        reason,
        guideStep + 1,
        TL_GROUPINGS_GUIDE_STEPS.length,
      );
    }
    setGuideStep(null);
    markTLGroupingsGuideSeen(apiKey);
  }

  // Bring the control the current guide step talks about into view.
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!guideTarget) return;
    const el = scrollAreaRef.current?.parentElement?.querySelector(
      `[data-guide-target="${guideTarget}"]`,
    );
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [guideTarget]);

  // Set of canonical TLIds present in the currently-loaded geojson, used to
  // surface "(N missing)" indicators when a grouping references TLs that no
  // longer exist (e.g. after a static asset update). We never auto-prune
  // those entries — we just inform the user.
  const loadedTLIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const seg of allSegments) set.add(tlIdFor(seg));
    return set;
  }, [allSegments]);

  function handleCreate() {
    const grouping = createGrouping(
      t("topsMap.groupingsDrawer.defaultGroupingName", { count: groupings.length + 1 }),
    );
    onStartEditing(grouping.id);
  }

  function handleExport() {
    const json = serializeForExport(groupings);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const date = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `tops-tl-groupings-${date}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    recordGroupingFileEvent({ action: "export", count: groupings.length });
  }

  function handleImportClick() {
    fileInputRef.current?.click();
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file later
    if (!file) return;
    const text = await file.text();
    const parsed = parseImport(text);
    if (!parsed) {
      setImportError(t("topsMap.groupingsDrawer.invalidImport"));
      recordGroupingFileEvent({ action: "import_invalid" });
      return;
    }
    setImportError(null);
    setPendingImport(text);
  }

  function applyImport(mode: "replace" | "merge") {
    if (!pendingImport) return;
    const result = importJSON(pendingImport, mode);
    setPendingImport(null);
    if (!result.ok) {
      setImportError(t("topsMap.groupingsDrawer.invalidImport"));
      recordGroupingFileEvent({ action: "import_invalid" });
      return;
    }
    recordGroupingFileEvent({ action: "import", mode, count: result.count });
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetHeader>
            <div className="flex items-center gap-1">
              <SheetTitle>{t("topsMap.groupingsDrawer.title")}</SheetTitle>
              {storageConsented && guideStep === null && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="text-muted-foreground"
                  onClick={openGuide}
                  title={t("topsMap.groupingsDrawer.guide.open")}
                  aria-label={t("topsMap.groupingsDrawer.guide.open")}
                >
                  <CircleHelp />
                </Button>
              )}
            </div>
            <SheetDescription>{t("topsMap.groupingsDrawer.description")}</SheetDescription>
          </SheetHeader>

          {!storageConsented ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
              <Database className="size-8 text-muted-foreground" aria-hidden />
              <p className="text-sm font-medium text-foreground">
                {t("topsMap.groupingsDrawer.consentTitle")}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("topsMap.groupingsDrawer.consentBody")}
              </p>
              <div className="flex flex-col items-center gap-2">
                <Button type="button" onClick={() => setStoredConsent("accepted")}>
                  {t("topsMap.groupingsDrawer.consentAccept")}
                </Button>
                <a
                  href="/privacy"
                  className="text-xs text-muted-foreground underline hover:text-foreground"
                >
                  {t("app.footer.privacy")}
                </a>
              </div>
            </div>
          ) : (
            <>
              {guideStep !== null && (
                <TLGroupingsGuide
                  step={guideStep}
                  onStepChange={setGuideStep}
                  onClose={closeGuide}
                />
              )}

              <div
                ref={scrollAreaRef}
                className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-1"
              >
                <div
                  data-guide-target="viewMode"
                  className={cn("flex flex-col gap-1.5", highlightIf("viewMode"))}
                >
                  <Label
                    id="tl-groupings-view-mode-label"
                    className="text-xs uppercase tracking-wide text-muted-foreground"
                  >
                    {t("topsMap.groupingsDrawer.viewMode")}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t("topsMap.groupingsDrawer.viewModeHint")}
                  </p>
                  <div
                    role="radiogroup"
                    aria-labelledby="tl-groupings-view-mode-label"
                    aria-describedby="tl-groupings-view-mode-help"
                    className="grid grid-cols-3 gap-2"
                  >
                    {(["all", "filter", "highlight"] as const).map((mode) => {
                      const active = viewMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => onViewModeChange(mode)}
                          className={`flex flex-col overflow-hidden rounded-md border text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            active
                              ? "border-primary ring-2 ring-primary"
                              : "opacity-80 hover:opacity-100 hover:border-foreground/40"
                          }`}
                        >
                          <img
                            src={VIEW_MODE_PREVIEWS[mode]}
                            alt=""
                            aria-hidden
                            width={256}
                            height={256}
                            loading="lazy"
                            className="aspect-square w-full object-cover"
                          />
                          <span
                            className={`flex flex-1 items-center justify-center px-1.5 py-1 text-center text-xs font-medium leading-tight ${
                              active ? "bg-primary text-primary-foreground" : "bg-muted"
                            }`}
                          >
                            {t(`topsMap.groupingsDrawer.modes.${mode}`)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p id="tl-groupings-view-mode-help" className="text-xs text-muted-foreground">
                    {t(`topsMap.groupingsDrawer.modeHelp.${viewMode}`)}
                  </p>
                  {viewMode !== "all" && activeGroupingIds.size === 0 && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      {t("topsMap.groupingsDrawer.noActiveGroupingHint")}
                    </p>
                  )}
                </div>

                <div
                  data-guide-target="files"
                  className={cn("flex flex-col gap-1.5", highlightIf("files"))}
                >
                  <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                    {t("topsMap.groupingsDrawer.filesTitle")}
                  </Label>
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={handleImportClick}>
                      <Upload className="size-4 mr-1" /> {t("topsMap.groupingsDrawer.import")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleExport}
                      disabled={groupings.length === 0}
                    >
                      <Download className="size-4 mr-1" /> {t("topsMap.groupingsDrawer.export")}
                    </Button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/json"
                      hidden
                      onChange={handleFileChange}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t("topsMap.groupingsDrawer.filesHelp")}
                  </p>
                  {importError && <p className="text-xs text-destructive">{importError}</p>}
                </div>

                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  data-guide-target="library"
                  className={cn(
                    "w-full shrink-0",
                    updateCount > 0 && "border-amber-500/70 bg-amber-500/5",
                    highlightIf("library"),
                  )}
                  onClick={() => setLibraryOpen(true)}
                >
                  <Globe className="size-4 mr-1" />
                  {t("topsMap.groupingsDrawer.library.browse")}
                  {updateCount > 0 && (
                    <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-amber-500 px-2 py-0.5 text-xs font-semibold text-white">
                      <span className="relative flex size-2" aria-hidden>
                        <span className="absolute inline-flex size-full animate-ping rounded-full bg-white opacity-75" />
                        <span className="relative inline-flex size-2 rounded-full bg-white" />
                      </span>
                      {t("topsMap.groupingsDrawer.library.updatesCount", { count: updateCount })}
                    </span>
                  )}
                </Button>

                <div className="flex flex-col">
                  {groupings.length === 0 && (
                    <div className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                      {t("topsMap.groupingsDrawer.empty")}
                    </div>
                  )}

                  <ul className="flex flex-col gap-2">
                    {groupings.map((g) => (
                      <TLGroupingListItem
                        key={g.id}
                        grouping={g}
                        isActive={activeGroupingIds.has(g.id)}
                        isEditing={editingGroupingId === g.id}
                        loadedTLIdSet={loadedTLIdSet}
                        signedIn={signedIn}
                        allSegments={allSegments}
                        onToggleActive={onToggleActive}
                        onStartEditing={onStartEditing}
                        onStopEditing={onStopEditing}
                        onRename={renameGrouping}
                        onSetColor={setColor}
                        onRequestDelete={setConfirmDelete}
                        onRequestPublish={setPublishTarget}
                        onRequestMarkElk={setMarkElkTarget}
                      />
                    ))}
                  </ul>
                </div>
              </div>

              <div className="flex shrink-0 flex-col gap-2">
                <div className="text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    {t("topsMap.groupingsDrawer.waysTitle")}
                  </p>
                  <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4">
                    <li>
                      <Trans
                        path="topsMap.groupingsDrawer.waysScratch"
                        components={{ strong: <strong className="text-foreground" /> }}
                      />
                    </li>
                    <li>
                      <Trans
                        path="topsMap.groupingsDrawer.waysLibrary"
                        components={{ strong: <strong className="text-foreground" /> }}
                      />
                    </li>
                  </ul>
                </div>
                <Button
                  type="button"
                  data-guide-target="newGrouping"
                  className={cn(highlightIf("newGrouping"))}
                  onClick={handleCreate}
                >
                  <Plus className="size-4 mr-1" /> {t("topsMap.groupingsDrawer.newGrouping")}
                </Button>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={confirmDelete !== null}
        title={t("topsMap.groupingsDrawer.deleteTitle")}
        description={
          confirmDelete ? (
            <Trans
              path="topsMap.groupingsDrawer.deleteDescription"
              values={{ name: confirmDelete.name }}
              components={{ strong: <strong /> }}
            />
          ) : undefined
        }
        confirmLabel={t("topsMap.groupingsDrawer.deleteConfirm")}
        cancelLabel={t("topsMap.groupingsDrawer.cancel")}
        variant="destructive"
        onConfirm={() => {
          if (confirmDelete) deleteGrouping(confirmDelete.id);
          setConfirmDelete(null);
        }}
        onCancel={() => setConfirmDelete(null)}
      />

      <Dialog
        open={pendingImport !== null}
        onOpenChange={(v) => {
          if (!v) setPendingImport(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("topsMap.groupingsDrawer.importTitle")}</DialogTitle>
            <DialogDescription>{t("topsMap.groupingsDrawer.importDescription")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setPendingImport(null)}>
              {t("topsMap.groupingsDrawer.cancel")}
            </Button>
            <Button variant="outline" size="sm" onClick={() => applyImport("replace")}>
              {t("topsMap.groupingsDrawer.replace")}
            </Button>
            <Button size="sm" onClick={() => applyImport("merge")}>
              {t("topsMap.groupingsDrawer.merge")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <GroupingLibraryDialog
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        store={store}
        isAdmin={isAdmin}
        signedIn={signedIn}
        initialTab={updateCount > 0 ? "subscriptions" : "browse"}
      />

      <PublishGroupingDialog
        open={publishTarget !== null}
        onOpenChange={(v) => {
          if (!v) setPublishTarget(null);
        }}
        grouping={publishTarget}
        editLibraryId={publishTarget?.publishedId}
        onPublished={(libraryId) => {
          if (publishTarget) store.markPublished(publishTarget.id, libraryId);
          setPublishTarget(null);
        }}
      />

      <MarkGroupingElkDialog
        open={effectiveMarkElkTarget !== null}
        onOpenChange={(v) => {
          if (!v) {
            setMarkElkTarget(null);
            // Defensive: if the user cancels the dialog before the
            // mount-side consume effect fires (e.g. preview was just
            // exited), drop the snapshot here too so the dialog
            // doesn't immediately re-mount via the derived target.
            dispatch(consumeDialogStateSnapshot());
          }
        }}
        grouping={effectiveMarkElkTarget}
        allSegments={allSegments}
      />
    </>
  );
}
