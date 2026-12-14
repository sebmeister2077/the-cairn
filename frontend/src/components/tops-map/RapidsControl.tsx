import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, X } from "lucide-react";
import { WorldDataIcon } from "./WorldDataIcon";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Slider } from "../ui/slider";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import {
  setShowRapids as setShowRapidsAction,
  setRapidsShowPredicted as setRapidsShowPredictedAction,
  setRapidsMinLikelihood as setRapidsMinLikelihoodAction,
  setRapidsShowClaimed as setRapidsShowClaimedAction,
  setRapidsShowReach as setRapidsShowReachAction,
  setRapidsReachMode as setRapidsReachModeAction,
  setRapidsReachMinY as setRapidsReachMinYAction,
  setSelectedRapid as setSelectedRapidAction,
  type RapidsReachMode,
} from "@/store/slices/mapView";
import { useRapidsOverlay } from "@/hooks/useRapidsOverlay";
import { filterRapids } from "@/lib/tops-map-view/rapids-clusters";
import { RAPID_REACH_FLOOR_Y } from "@/lib/rapids/reach";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/helpers/utils";
import { Choice, NumberField } from "./site-search/fields";

interface RapidsControlProps {
  /** `"card"` for the controls column, `"fullscreen"` for the floating stack. */
  variant?: "card" | "fullscreen";
}

/**
 * Toggle + filters for the combined Rapids overlay (recorded + generated).
 * Self-contained (reads/writes the `mapView` slice and shares the page's
 * rapids query for the counts), so the controls column and the fullscreen
 * overlay render the same panel.
 */
export function RapidsControl({ variant = "card" }: RapidsControlProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const fullscreen = variant === "fullscreen";

  const showAdvancedMapOptions = useAppSelector((s) => s.mapView.showAdvancedMapOptions);
  const showRapids = useAppSelector((s) => s.mapView.showRapids);
  const showPredicted = useAppSelector((s) => s.mapView.rapidsShowPredicted);
  const minLikelihood = useAppSelector((s) => s.mapView.rapidsMinLikelihood);
  const showClaimed = useAppSelector((s) => s.mapView.rapidsShowClaimed);
  const showReach = useAppSelector((s) => s.mapView.rapidsShowReach);
  const reachMode = useAppSelector((s) => s.mapView.rapidsReachMode);
  const reachMinY = useAppSelector((s) => s.mapView.rapidsReachMinY);
  const selectedRapid = useAppSelector((s) => s.mapView.selectedRapid);
  // Keep the last rapid around so the link can fade out instead of blanking.
  const [shownRapid, setShownRapid] = useState(selectedRapid);
  if (selectedRapid && selectedRapid !== shownRapid) setShownRapid(selectedRapid);

  const setShowRapids = useCallback(
    (next: boolean) => dispatch(setShowRapidsAction(next)),
    [dispatch],
  );
  const setShowPredicted = useCallback(
    (next: boolean) => dispatch(setRapidsShowPredictedAction(next)),
    [dispatch],
  );
  const setMinLikelihood = useCallback(
    (next: number) => dispatch(setRapidsMinLikelihoodAction(next)),
    [dispatch],
  );
  const setShowClaimed = useCallback(
    (next: boolean) => dispatch(setRapidsShowClaimedAction(next)),
    [dispatch],
  );
  const setShowReach = useCallback(
    (next: boolean) => dispatch(setRapidsShowReachAction(next)),
    [dispatch],
  );
  const setReachMode = useCallback(
    (next: RapidsReachMode) => dispatch(setRapidsReachModeAction(next)),
    [dispatch],
  );
  const setReachMinY = useCallback(
    (next: number) => dispatch(setRapidsReachMinYAction(next)),
    [dispatch],
  );

  const rapidsQuery = useRapidsOverlay(showAdvancedMapOptions && showRapids);
  const data = rapidsQuery.data;
  const shownCount = useMemo(
    () =>
      data
        ? filterRapids(data.markers, { showPredicted, minLikelihood, showClaimed }).length
        : 0,
    [data, showPredicted, minLikelihood, showClaimed],
  );

  if (!showAdvancedMapOptions) return null;

  const pct = Math.round(minLikelihood * 100);

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-md border px-3 py-2 text-sm",
        fullscreen && "bg-background/95 shadow-md backdrop-blur",
      )}
    >
      <div
        onClick={() => setShowRapids(!showRapids)}
        className="cursor-pointer flex items-center gap-2"
      >
        <Switch checked={showRapids} aria-label={t("topsMap.showRapidsOverlay")} />
        <WorldDataIcon layer="rapids" />
        <Label className="cursor-pointer">{t("topsMap.showRapids")}</Label>
        <span className="text-xs text-muted-foreground">
          {t("topsMap.totalCount", { count: (data?.counts.total ?? 0).toLocaleString() })}
        </span>
      </div>
      <div
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: showRapids ? "1fr" : "0fr" }}
        aria-hidden={!showRapids}
        inert={!showRapids}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-2 pt-1">
            {data && (
              <span className="text-[11px] text-muted-foreground leading-snug">
                {t("topsMap.rapidsBreakdown", {
                  confirmed: data.counts.confirmed.toLocaleString(),
                  recorded: data.counts.recordedOnly.toLocaleString(),
                  predicted: data.counts.predicted.toLocaleString(),
                })}
                {" · "}
                <span className="font-medium text-foreground">
                  {t("topsMap.rapidsShowing", { count: shownCount.toLocaleString() })}
                </span>
              </span>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)] text-[11px] leading-snug">
              <p
                className={cn(
                  "[grid-area:1/1] min-w-0 self-center text-muted-foreground transition-opacity duration-300 motion-reduce:transition-none",
                  selectedRapid ? "pointer-events-none opacity-0" : "opacity-100",
                )}
                aria-hidden={!!selectedRapid}
              >
                {t("topsMap.rapidsCalculatorHint")}
              </p>
              <div
                className={cn(
                  "[grid-area:1/1] flex min-w-0 items-center gap-1 transition-opacity duration-300 motion-reduce:transition-none",
                  selectedRapid ? "opacity-100" : "pointer-events-none opacity-0",
                )}
                aria-hidden={!selectedRapid}
                inert={!selectedRapid}
              >
                <Link
                  to={
                    shownRapid
                      ? `/tools/rapids-calculator?x=${shownRapid.x}&y=${shownRapid.y}&z=${shownRapid.z}`
                      : "/tools/rapids-calculator"
                  }
                  className="min-w-0 font-medium text-primary hover:underline"
                >
                  {t("topsMap.rapidsOpenInCalculator", {
                    x: shownRapid?.x ?? "–",
                    y: shownRapid?.y ?? "–",
                    z: shownRapid?.z ?? "–",
                  })}
                  <ArrowRight className="ml-0.5 inline size-3 align-[-2px]" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  onClick={() => dispatch(setSelectedRapidAction(null))}
                  aria-label={t("topsMap.rapidsClearSelection")}
                  title={t("topsMap.rapidsClearSelection")}
                  className="ml-auto shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div
              className="cursor-pointer flex items-center gap-2"
              onClick={() => setShowPredicted(!showPredicted)}
            >
              <Switch
                checked={showPredicted}
                aria-label={t("topsMap.rapidsShowPredicted")}
                className="scale-90"
              />
              <Label className="cursor-pointer text-xs">{t("topsMap.rapidsShowPredicted")}</Label>
            </div>
            <div className={cn("flex items-center gap-2", !showPredicted && "opacity-50")}>
              <span className="text-[10px] text-muted-foreground w-20 shrink-0">
                {t("topsMap.rapidsMinLikelihood")}
              </span>
              <Slider
                value={pct}
                min={0}
                max={100}
                step={25}
                onValueChange={(v) => setMinLikelihood(v / 100)}
                aria-label={t("topsMap.rapidsMinLikelihood")}
                className="flex-1"
                disabled={!showPredicted}
              />
              <span className="text-[10px] text-muted-foreground tabular-nums w-14 text-right">
                {pct >= 100 ? t("topsMap.rapidsCertainOnly") : `≥ ${pct}%`}
              </span>
            </div>
            <div
              className="cursor-pointer flex items-center gap-2"
              onClick={() => setShowClaimed(!showClaimed)}
            >
              <Switch
                checked={showClaimed}
                aria-label={t("topsMap.rapidsShowClaimed")}
                className="scale-90"
              />
              <Label className="cursor-pointer text-xs">{t("topsMap.rapidsShowClaimed")}</Label>
            </div>
            <div
              className="cursor-pointer flex items-center gap-2"
              onClick={() => setShowReach(!showReach)}
            >
              <Switch
                checked={showReach}
                aria-label={t("topsMap.rapidsShowReach")}
                className="scale-90"
              />
              <Label className="cursor-pointer text-xs">{t("topsMap.rapidsShowReach")}</Label>
            </div>
            {showReach && (
              <div className="flex flex-col gap-1.5 pl-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Choice
                    value={reachMode}
                    onChange={setReachMode}
                    options={[
                      { value: "max", label: t("topsMap.rapidsReachMax", { y: RAPID_REACH_FLOOR_Y }) },
                      { value: "elevation", label: t("topsMap.rapidsReachElevation") },
                    ]}
                  />
                  {reachMode === "elevation" && (
                    <NumberField
                      value={reachMinY}
                      min={0}
                      max={255}
                      suffix="Y"
                      inputClassName="w-14"
                      onChange={(v) => setReachMinY(v ?? 110)}
                    />
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground leading-snug">
                  {t("topsMap.rapidsReachNote")}
                </p>
              </div>
            )}
            {data?.scanRadiusBlocks != null && (
              <p className="text-[11px] text-muted-foreground leading-snug">
                {t("topsMap.rapidsNote", { radius: data.scanRadiusBlocks.toLocaleString() })}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
