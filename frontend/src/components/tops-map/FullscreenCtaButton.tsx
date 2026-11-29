import { Expand } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/helpers/utils";
import { useTranslation } from "@/lib/i18n";

interface FullscreenCtaButtonProps {
  onClick: () => void;
  /**
   * `"toolbar"`: two-line call-to-action for the map toolbar (`sm+`).
   * `"floating"`: compact pill overlaid on the map (phones).
   */
  variant?: "toolbar" | "floating";
  className?: string;
}

/**
 * "Open full map" call-to-action. Spells out what fullscreen gives the user
 * (a bigger map with the controls floating on top) instead of a bare
 * "Fullscreen" label, and briefly pulses to draw the eye on first render.
 */
export function FullscreenCtaButton({
  onClick,
  variant = "toolbar",
  className,
}: FullscreenCtaButtonProps) {
  const { t } = useTranslation();

  const attentionDot = (
    <span className="pointer-events-none absolute -top-1 -right-1 flex size-3" aria-hidden>
      <span className="absolute inline-flex size-full rounded-full bg-primary opacity-75 animate-ping [animation-iteration-count:4] motion-reduce:hidden" />
      <span className="relative inline-flex size-3 rounded-full border-2 border-background bg-primary" />
    </span>
  );

  if (variant === "floating") {
    return (
      <Button
        type="button"
        variant="default"
        size="sm"
        className={cn("relative h-9 gap-1.5 rounded-full px-3 shadow-lg shadow-black/30", className)}
        // Keep the map container's drag handler from pointer-capturing the
        // tap, which would swallow the click on touch devices.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onClick}
        aria-label={t("topsMap.enterFullscreenMapView")}
      >
        <Expand className="size-4" />
        <span className="text-xs font-semibold">{t("topsMap.openFullMap")}</span>
        {attentionDot}
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="default"
      className={cn(
        "relative h-auto gap-2 py-1 pl-1.5 pr-3 shadow-md shadow-primary/30 ring-1 ring-primary/40 hover:-translate-y-px hover:bg-primary/90 hover:shadow-lg hover:shadow-primary/40",
        className,
      )}
      onClick={onClick}
      title={t("topsMap.openFullMapHint")}
    >
      <span className="flex size-7 items-center justify-center rounded-md bg-primary-foreground/15">
        <Expand className="size-4 transition-transform duration-200 group-hover/button:scale-110" />
      </span>
      <span className="flex flex-col items-start text-left leading-tight">
        <span className="text-sm font-semibold">{t("topsMap.openFullMap")}</span>
        <span className="text-[11px] font-normal opacity-80">
          {t("topsMap.openFullMapSubtitle")}
        </span>
      </span>
      {attentionDot}
    </Button>
  );
}
